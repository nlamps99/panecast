//! DR2's local-conversations-v1 host. The owner, not this executable, stores the transcript.
use crate::{digest, private_dir, save, tasks::Ledger};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    env,
    fs::{self, OpenOptions},
    io::{BufRead, BufReader, Read, Seek, Write},
    os::fd::AsRawFd,
    os::unix::{
        fs::{FileTypeExt, PermissionsExt},
        net::{UnixListener, UnixStream},
    },
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};

struct Link {
    reader: BufReader<UnixStream>,
    next: u64,
    changed: bool,
}

impl Link {
    // Wait before reading a whole JSON line. A read timeout could discard
    // the first half of a message delivered in two writes.
    fn readable(&self, ms: i32) -> Result<bool> {
        if !self.reader.buffer().is_empty() {
            return Ok(true);
        }
        let mut descriptor = libc::pollfd {
            fd: self.reader.get_ref().as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        // SAFETY: we borrow the open socket and one initialized pollfd.
        let n = unsafe { libc::poll(&mut descriptor, 1, ms) };
        if n < 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(n > 0)
    }

    fn recv(&mut self) -> Result<Value> {
        let mut raw = String::new();
        ensure!(
            self.reader.by_ref().take(16_777_216).read_line(&mut raw)? > 0,
            "会话服务断开"
        );
        let msg: Value = serde_json::from_str(&raw)?;
        if msg["event"] == "conversation-changed" && msg["change"]["kind"] == "message" {
            self.changed = true;
        }
        Ok(msg)
    }

    fn call(&mut self, cmd: &str, mut params: Value) -> Result<Value> {
        self.next += 1;
        params["cmd"] = cmd.into();
        params["id"] = self.next.into();
        writeln!(self.reader.get_mut(), "{params}")?;
        loop {
            let response = self.recv()?;
            if response["id"] == self.next {
                if response["ok"] != true {
                    let code = response["error"]["code"].as_str().unwrap_or("refused");
                    bail!("DR2 拒绝 {cmd} ({code})")
                }
                return Ok(response["data"].clone());
            }
        }
    }
    fn op(&mut self, chat: &str, key: &str, op: Value) -> Result<()> {
        let args = json!({"conversation":chat,"idempotency_key":key,"op":op});
        for round in 0..=6 {
            match self.call("conversation-op", args.clone()) {
                Ok(_) => return Ok(()),
                Err(err) if round < 6 && err.to_string().contains("agent_rate") => {
                    thread::sleep(Duration::from_millis(500))
                }
                Err(err) => return Err(err),
            }
        }
        unreachable!()
    }
    fn flush(&mut self, ledger: &mut Ledger, path: &Path) -> Result<()> {
        if let Some((k, text)) = &ledger.outbox {
            self.op(&ledger.conversation,k,json!({"kind":"message.send","client_msg_id":k,"parts":[{"type":"text","text":text}]}))?;
            ledger.outbox = None;
            save(path, ledger)?;
        }
        Ok(())
    }

    fn chat(&mut self, workspace: bool) -> Result<String> {
        let chats = self.call("conversation-list", json!({}))?;
        let mut mine = chats["conversations"]
            .as_array()
            .context("没有会话列表")?
            .iter()
            .filter(|c| {
                c["participants"].as_array().is_some_and(|p| {
                    p.len() == 2
                        && p.iter().any(|x| x["id"] == "agent_mux")
                        && p.iter().any(|x| x["id"] == "user_local")
                })
            });
        let current = if let Some(c) = mine.next() {
            ensure!(mine.next().is_none(), "多个默认会话，拒绝猜测");
            c.clone()
        } else {
            let title = if workspace {
                crate::DEFAULT_NAME.into()
            } else {
                env::var("MUX_CHIEF_TITLE").unwrap_or_else(|_| "Chief".into())
            };
            let display = if workspace {
                crate::DEFAULT_NAME
            } else {
                "mux"
            };
            self.call("conversation-create",json!({"idempotency_key":"home-chief","actor":"user_local",
            "title":title,
            "participants":[{"id":"user_local","kind":"human","display_name":env::var("MUX_USER_NAME").unwrap_or_else(|_|"You".into())},
            {"id":"agent_mux","kind":"agent","display_name":display,"agent_class":"mux"}]}))?["conversation"].clone()
        };
        Ok(current["id"].as_str().context("对话缺少编号")?.to_owned())
    }
}

// Only the owner can route stop here. Stopping a wait does not terminate a user's agent.
fn controls(dir: &Path, cancel: Arc<AtomicBool>, busy: Arc<AtomicBool>) -> Result<()> {
    private_dir(dir)?;
    let socket = dir.join("tools.sock");
    let root = dir.parent().context("没有助手目录")?.to_owned();
    if let Ok(meta) = socket.symlink_metadata() {
        ensure!(meta.file_type().is_socket(), "控制地址被占用");
        fs::remove_file(&socket)?;
    }
    let listener = UnixListener::bind(&socket)?;
    fs::set_permissions(&socket, fs::Permissions::from_mode(0o600))?;
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
            let mut conn = BufReader::new(stream);
            let mut line = String::new();
            if conn.by_ref().take(4096).read_line(&mut line).is_err() {
                continue;
            }
            let Ok(request) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let reply = match request["tool"].as_str() {
                Some("stop") => {
                    let active = busy.load(Ordering::Acquire);
                    if active {
                        cancel.store(true, Ordering::Release);
                    }
                    json!({"stopped":active})
                }
                Some("engine") => crate::model::control(&root, &request).unwrap_or_else(
                    |err| json!({"error":{"code":"invalid_engine","message":err.to_string()}}),
                ),
                _ => {
                    json!({"error":{"code":"unsupported","message":"当前工作区的车头不支持这项操作。"}})
                }
            };
            let _ = writeln!(conn.get_mut(), "{reply}");
        }
    });
    Ok(())
}

fn serve(home: &Path, socket: &Path, cancel: &AtomicBool, busy: &AtomicBool) -> Result<()> {
    let stream = UnixStream::connect(socket)?;
    let mut link = Link {
        reader: BufReader::new(stream),
        next: 0,
        changed: true,
    };
    let chat = link.chat(home.join("workspace.json").try_exists()?)?;
    let token = fs::read_to_string(env::var_os("MUX_AGENT_TOKEN_FILE").context("缺少会话令牌")?)?;
    link.call(
        "conversation-bind",
        json!({"participant":"agent_mux","token":token.trim()}),
    )?;
    link.call("subscribe", json!({}))?;
    let path = home.join("tasks.json");
    let mut first = !path.try_exists()?;
    let mut ledger = Ledger::load(&path, &chat)?;
    link.flush(&mut ledger, &path)?;
    let workspace = home.join("workspace.json").is_file();
    let mut next_check = std::time::Instant::now() + Duration::from_secs(60);
    let mut next_review = std::time::Instant::now();
    let mut last_activity = None::<std::time::Instant>;
    loop {
        while !link.changed {
            if workspace {
                let wait = next_check.saturating_duration_since(std::time::Instant::now());
                if wait.is_zero() {
                    next_check = std::time::Instant::now() + Duration::from_secs(60);
                    let quiet =
                        last_activity.is_none_or(|at| at.elapsed() >= Duration::from_secs(1800));
                    let check = std::time::Instant::now() >= next_review;
                    let result = idle(&mut link, &ledger, home, cancel, busy, quiet, check);
                    busy.store(false, Ordering::Release);
                    if matches!(result, Ok(true)) {
                        next_review = std::time::Instant::now() + Duration::from_secs(600);
                    }
                    if result.is_err() {
                        eprintln!("车头本地记忆检查未完成，聊天仍可使用。");
                    }
                    continue;
                }
                if !link.readable(wait.as_millis().max(1) as i32)? {
                    continue;
                }
            }
            link.recv()?;
        }
        link.changed = false;
        let snapshot = link.call(
            "conversation-snapshot",
            json!({"conversation":chat,"tail":100}),
        )?;
        let messages = snapshot["messages"].as_array().context("对话不可用")?;
        if first {
            first = false;
            // A restored transcript is not an instruction queue. The only pending
            // first contact can be the incoming message that just launched this host.
            if let Some(last) = messages.last() {
                ledger.through = last["seq"].as_u64().unwrap_or_default().saturating_sub(1);
            } else if let Ok(scope) = crate::workspace::Scope::load(home)
                && scope.interactive
                && scope.validate().is_ok()
            {
                let welcome = crate::tasks::welcome(&scope);
                ledger.outbox = Some(("dr2-welcome".into(), welcome));
            }
            save(&path, &ledger)?;
            link.flush(&mut ledger, &path)?;
        }
        for msg in messages {
            let Some(seq) = msg["seq"].as_u64() else {
                continue;
            };
            if msg["author"] != "user_local" || seq <= ledger.through {
                continue;
            }
            let id = msg["id"].as_str().context("缺少消息编号")?;
            let body = msg["parts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|p| p["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n");
            let key = format!("dr2:{}", &digest(format!("{chat}:{id}"))[..24]);
            last_activity = Some(std::time::Instant::now());
            ledger.through = seq;
            // A crash after this point must not execute the same command again.
            ledger.outbox = Some((
                key.clone(),
                "处理期间后台中断，已停止跟进。请查看进度并核对原会话。".into(),
            ));
            save(&path, &ledger)?;
            link.op(
                &chat,
                &format!("dr2-cursor:{seq}"),
                json!({"kind":"read_cursor.set","seq":seq}),
            )?;
            link.call(
                "conversation-typing",
                json!({"conversation":chat,"on":true}),
            )?;
            cancel.store(false, Ordering::Release);
            busy.store(true, Ordering::Release);
            let reply = ledger
                .handle(home, &body, id, cancel)
                .unwrap_or_else(|e| format!("未继续处理 · {e}"));
            busy.store(false, Ordering::Release);
            ledger.outbox = Some((key, reply));
            save(&path, &ledger)?;
            link.flush(&mut ledger, &path)?;
            link.call(
                "conversation-typing",
                json!({"conversation":chat,"on":false}),
            )?;
        }
    }
}

pub fn run(socket: &Path, home: &Path) -> Result<()> {
    ensure!(socket.is_absolute() && home.is_absolute(), "需要绝对路径");
    let state = home.join("state");
    private_dir(&state)?;
    let mut lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(state.join("host.lock"))?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(std::fs::TryLockError::WouldBlock) => return Ok(()),
        Err(e) => return Err(e.into()),
    }
    lock.set_len(0)?;
    lock.rewind()?;
    writeln!(lock, "{}\n1\nflock", std::process::id())?;
    lock.flush()?;
    let cancel = Arc::new(AtomicBool::new(false));
    let busy = Arc::new(AtomicBool::new(false));
    controls(&home.join("optchat"), cancel.clone(), busy.clone())?;
    let mut signals = signal_hook::iterator::Signals::new([libc::SIGTERM, libc::SIGINT])?;
    let closing = cancel.clone();
    let active = busy.clone();
    thread::spawn(move || {
        if signals.forever().next().is_some() {
            closing.store(true, Ordering::Release);
            for _ in 0..60 {
                if !active.load(Ordering::Acquire) {
                    break;
                }
                thread::sleep(Duration::from_millis(45));
            }
            std::process::exit(0);
        }
    });
    let mut failures = 0;
    loop {
        let before = std::time::Instant::now();
        match serve(home, socket, &cancel, &busy) {
            Ok(()) => return Ok(()),
            Err(e) => {
                busy.store(false, Ordering::Release);
                if before.elapsed() > Duration::from_secs(30) {
                    failures = 0;
                }
                failures += 1;
                if failures >= 5 {
                    return Err(e);
                }
                thread::sleep(Duration::from_millis(500));
            }
        }
    }
}

// Any new foreground message preempts background inference. Validate the
// project binding and selected service after each wait, before saving data.
fn while_idle<T: Send>(
    link: &Link,
    cancel: &AtomicBool,
    work: impl FnOnce() -> Result<T> + Send,
) -> Result<T> {
    thread::scope(|scope| {
        let worker = scope.spawn(work);
        while !worker.is_finished() {
            if link.readable(180).unwrap_or(true) {
                cancel.store(true, Ordering::Release);
                break;
            }
        }
        let result = worker
            .join()
            .map_err(|_| anyhow::anyhow!("后台任务已中断"))?;
        ensure!(!cancel.load(Ordering::Acquire), "前台消息优先");
        result
    })
}

fn idle(
    link: &mut Link,
    ledger: &Ledger,
    home: &Path,
    cancel: &AtomicBool,
    busy: &AtomicBool,
    quiet: bool,
    check: bool,
) -> Result<bool> {
    use crate::{memory, workers, workspace::Scope};
    let s = Scope::load(home)?;
    let Some((stream, approved)) = ledger.review_scope(&s)? else {
        return Ok(false);
    };
    let engine = &crate::model::for_scope(&s)?;
    if !memory::location(home, &s)?.try_exists()? || approved.provider() != engine.provider() {
        return Ok(false);
    }
    let book = memory::Book::open(home, &s)?;
    let valid = || -> Result<()> {
        let current = Scope::load(home)?;
        current.validate()?;
        ensure!(
            !cancel.load(Ordering::Acquire)
                && ledger.review_scope(&current)?.is_some()
                && &crate::model::for_scope(&current)? == engine,
            "项目或模型已改变"
        );
        Ok(())
    };
    let flush = |link: &mut Link| -> Result<()> {
        if let Some((id, text)) = book.outgoing()? {
            valid()?;
            let key = format!("dr2-wake-{}", &digest(format!("{stream}:{id}"))[..24]);
            link.op(&ledger.conversation,&key,json!({"kind":"message.send","client_msg_id":key,"parts":[{"type":"text","text":text}]}))?;
            book.posted()?;
        }
        Ok(())
    };
    let time = chrono::Local::now();
    cancel.store(false, Ordering::Release);
    flush(link)?;
    if link.changed {
        return Ok(false);
    }
    if let Some(mut w) = book.claim(time)? {
        busy.store(true, Ordering::Release);
        let result = (|| -> Result<()> {
            valid()?;
            if let Some(agent) = &w.agent {
                let report = while_idle(link, cancel, || {
                    s.dispatch_timer(agent, w.id(), &w.note, cancel)
                })?;
                valid()?;
                return book.dispatched(&mut w, &report);
            }
            let mut merged = Vec::new();
            for pr in w.prs() {
                if book.known_pr(stream, &pr)?
                    && while_idle(link, cancel, || {
                        Ok(workers::pr_merged(&pr, cancel).unwrap_or(false))
                    })?
                {
                    merged.push(pr);
                }
            }
            valid()?;
            book.follow(
                &mut w,
                &ledger.follow_status(&s)?,
                &merged,
                |prompt, limit| {
                    valid()?;
                    let result = while_idle(link, cancel, || {
                        workers::metered(engine, prompt, limit, cancel)
                    })?;
                    valid()?;
                    Ok(result)
                },
            )
        })();
        if let Err(err) = result {
            book.fail_wake(&mut w, cancel.load(Ordering::Acquire))?;
            return Err(err);
        }
        flush(link)?;
        return Ok(false);
    }
    if !check {
        return Ok(false);
    }
    if book.review_due(stream, time, quiet)? {
        busy.store(true, Ordering::Release);
        let result = book.review_priced(stream, &engine.label(), time, |prompt| {
            valid()?;
            let reply = while_idle(link, cancel, || {
                workers::metered(engine, prompt, None, cancel)
            })?;
            valid()?;
            Ok(reply)
        });
        if let Err(e) = result {
            if !cancel.load(Ordering::Acquire) {
                book.review_failed(time)?;
            }
            return Err(e);
        }
    }
    Ok(true)
}
