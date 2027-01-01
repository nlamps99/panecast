//! Antigravity CLI transport for one live terminal. A cmux attach client is
//! a placement, not an agent. Only follow a verified, single-terminal local
//! attachment. Never infer a route from a tab's label or its rendered screen.
use super::*;
use std::{
    os::unix::fs::{FileTypeExt, MetadataExt},
    sync::atomic::{AtomicBool, Ordering},
};

const HARNESS: &str = "antigravity";

/// Only these static hints may appear in the roster. Never show stderr,
/// hook text, a peer's title or the actual path of a different project.
#[derive(Debug)]
pub(super) struct RosterHint(pub &'static str);

impl std::fmt::Display for RosterHint {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

const WRONG_DIR: RosterHint =
    RosterHint("有一个 agy 的目录与本工作区不一致。请从本项目根目录启动 agy。");
const NO_SESSION: RosterHint = RosterHint(
    "检测到 agy，尚未核实会话编号。请在 agy 中完成登录和首次对话，再发「成员」。若仍未出现，可在普通终端运行 cmux agent hook status antigravity 检查钩子。",
);

pub(super) struct Live {
    pub member: Agent,
    socket: PathBuf,
    terminal: String,
    job: Job,
    hook_id: String,
    last_at: u64,
    last_reply: String,
}

// The CLI's process.show pid belongs to the PTY owner (often zsh or
// login), which survives an agy restart. Ask only about that process
// and its foreground group leader. Never list other terminals or argv.
#[derive(Debug, PartialEq, Eq, Serialize)]
struct Job {
    owner: u32,
    leader: u32,
    started: String,
}

fn foreground_job(process: &Value) -> Result<Job> {
    fn ps(pid: u32, fields: &str) -> Result<String> {
        let out = Command::new("/bin/ps")
            .env_clear()
            .env("LC_ALL", "C")
            .args(["-p", &pid.to_string(), "-o", fields])
            .output()?;
        ensure!(out.status.success(), "前台进程已退出");
        Ok(String::from_utf8(out.stdout)?.trim().into())
    }
    let owner = process["pid"]
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .filter(|&n| n > 1)
        .context("无有效终端进程")?;
    let leader = ps(owner, "tpgid=")?.parse::<u32>()?;
    ensure!(leader > 1, "终端没有前台进程");
    let row = ps(leader, "tpgid=,lstart=")?;
    let (group, start) = row
        .split_once(char::is_whitespace)
        .context("前台进程已退出")?;
    ensure!(
        group.parse::<u32>()? == leader && !start.trim().is_empty(),
        "前台进程已切换"
    );
    Ok(Job {
        owner,
        leader,
        started: start.trim().into(),
    })
}

fn socket_id(path: &Path) -> Result<(u64, u64)> {
    let info = fs::symlink_metadata(path)?;
    ensure!(
        info.file_type().is_socket()
            && info.uid() == unsafe { libc::geteuid() }
            && info.mode() & 0o077 == 0,
        "连接不是本用户的私有 cmux 套接字。"
    );
    Ok((info.dev(), info.ino()))
}

fn trusted_agy(executable: &str) -> bool {
    let actual = Path::new(executable);
    if !actual.is_absolute() || actual.file_name().is_none_or(|f| f != "agy") {
        return false;
    }
    let Ok(real) = actual.canonicalize() else {
        return false;
    };
    agy_locations().any(|p| p.canonicalize().is_ok_and(|exe| exe == real))
}

fn agy_locations() -> impl Iterator<Item = PathBuf> {
    ["/opt/homebrew/bin/agy", "/usr/local/bin/agy"]
        .into_iter()
        .map(PathBuf::from)
        .chain(env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/bin/agy")))
}

fn session_key(text: &str) -> bool {
    (8..=128).contains(&text.len())
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn ready(v: &str) -> bool {
    matches!(v, "idle" | "done" | "ready")
}

fn source_tab(tab: &Value, term: &str) -> bool {
    field(tab, "content_kind") == "terminal"
        && id(field(tab, "id"), "tab_")
        && field(tab, "content_id") == term
        && id(term, "term_")
}

fn matches_dir(text: &str, project: &Path) -> bool {
    let p = Path::new(text);
    p.is_absolute() && p.canonicalize().is_ok_and(|d| d == project)
}

fn attachment(process: &Value, local: &Path) -> Result<(PathBuf, String)> {
    let args = process["argv"].as_array().context("缺少接入参数")?;
    let [bin, verb, selector, endpoint, flag, term] = args.as_slice() else {
        bail!("不支持的接入方式")
    };
    let cli = bin.as_str().context("无接入程序")?;
    ensure!(
        verb == "attach"
            && flag == "--terminal"
            && process["executable"] == cli
            && process["foreground_executable"] == cli,
        "不是单终端接入"
    );
    // The process is inspected, never executed. All queries and sends use
    // this DR2's own bundled CLI, including when the source is an RC client.
    let session = match cli {
        "/Applications/cmux RC.app/Contents/Resources/bin/cmux" => "cmux-app-rc",
        "/Applications/cmux DEV fleet.app/Contents/Resources/bin/cmux" => "cmux-app-fleet",
        _ => bail!("无法核实接入来源"),
    };
    let parent = local.parent().context("缺少本机会话目录")?;
    let socket = parent.join(format!("{session}.sock"));
    let addr = endpoint.as_str().context("接入缺少会话地址")?;
    let same = match selector.as_str() {
        Some("--socket") => {
            Path::new(addr).is_absolute()
                && Path::new(addr).canonicalize()? == socket.canonicalize()?
                && !Path::new(addr).is_symlink()
        }
        Some("--session") => addr == session,
        _ => false,
    };
    let terminal = term.as_str().context("缺少源终端")?;
    ensure!(
        same && socket != local && id(terminal, "term_"),
        "接入地址不属于本机的指定来源"
    );
    socket_id(&socket)?;
    Ok((socket, terminal.into()))
}

fn timestamp(v: &Value) -> u64 {
    v.as_u64()
        .or_else(|| v.as_str()?.parse().ok())
        .unwrap_or_default()
}

fn hook<'a>(data: &'a Value, term: &str) -> Result<&'a Value> {
    let rows = data.as_array().context("无 Agent 记录")?;
    let mut active = rows.iter().filter(|row| {
        field(row, "terminal_id") == term
            && !matches!(field(row, "status"), "ended" | "closed")
            && field(row, "state") != "ended"
    });
    let r = active.next().context("此终端未运行 Agent")?;
    ensure!(
        active.next().is_none()
            && r["source"] == "hook"
            && field(&r["extra"], "agent") == HARNESS
            && session_key(field(&r["extra"], "agent_session_id"))
            && id(field(r, "id"), "agent_")
            && id(field(r, "session_id"), "session_"),
        "无法核实 Antigravity 会话。"
    );
    Ok(r)
}

fn idle(row: &Value, term: &Value) -> bool {
    let status = row["status"]
        .as_str()
        .unwrap_or_else(|| field(row, "state"));
    ready(status)
        && row["state"].as_str().is_none_or(ready)
        && term["extra"]["program_status"]
            .as_array()
            .into_iter()
            .flatten()
            .all(|p| field(p, "app") == HARNESS && ready(field(p, "state")))
}

impl Scope {
    fn terminal_command(&self, socket: &Path) -> Command {
        let mut cmd = self.cmux();
        cmd.env_remove("CMUX_TUI_TERMINAL_ID")
            .env_remove("CMUX_WORKSPACE_ID")
            .env_remove("CMUX_SOCKET_PATH")
            .env("CMUX_TUI_SOCKET", socket)
            .arg("--socket")
            .arg(socket);
        cmd
    }

    fn read_terminal(&self, socket: &Path, args: &[&str]) -> Result<Value> {
        let raw = command(
            self.terminal_command(socket).args(args),
            "",
            Duration::from_secs(5),
            None,
        )?;
        Ok(serde_json::from_slice(&raw)?)
    }

    /// Follow only the source tab's own ancestry. No global workspace,
    /// terminal or agent list; no arbitrary socket supplied by a tab.
    fn source_workspace(&self, socket: &Path, terminal: &str, tab_id: &str) -> Result<String> {
        let tab = self.read_terminal(socket, &["tab", tab_id, "show"])?;
        ensure!(
            tab["id"] == tab_id && source_tab(&tab, terminal),
            "源标签已变化"
        );
        let pane = field(&tab, "pane_id");
        ensure!(id(pane, "pane_"), "找不到源窗格");
        let pane = self.read_terminal(socket, &["pane", pane, "show"])?;
        let screen = field(&pane, "screen_id");
        ensure!(id(screen, "screen_"), "找不到源屏幕");
        let screen = self.read_terminal(socket, &["screen", screen, "show"])?;
        let workspace = field(&screen, "workspace_id");
        ensure!(id(workspace, "ws_"), "没有可验证的源工作区");
        Ok(workspace.into())
    }

    pub(super) fn terminal_agent(&self, tab: &Value) -> Result<Live> {
        let local = field(tab, "content_id");
        ensure!(
            source_tab(tab, local)
                && local != self.terminal
                && tab["workspace_id"]
                    .as_str()
                    .is_none_or(|id| id == self.workspace),
            "非本工作区终端"
        );
        let process = self.read_terminal(&self.socket, &["terminal", local, "process", "show"])?;
        let attached = !trusted_agy(field(&process, "foreground_executable"));
        let (socket, term, agent_proc, bridge_pid) = if attached {
            let (socket, term) = attachment(&process, &self.socket)?;
            ensure!(
                matches_dir(field(&process, "cwd"), &self.cwd),
                "接入目录已改变"
            );
            let agent_proc =
                self.read_terminal(&socket, &["terminal", &term, "process", "show"])?;
            (
                socket,
                term,
                agent_proc,
                process["pid"].as_u64().context("没有接入进程")?,
            )
        } else {
            (self.socket.clone(), local.into(), process, 0)
        };
        ensure!(
            trusted_agy(field(&agent_proc, "foreground_executable")),
            "前台不是 agy"
        );
        matches_dir(field(&agent_proc, "foreground_cwd"), &self.cwd)
            .then_some(())
            .context(WRONG_DIR)?;
        let job = foreground_job(&agent_proc)?;
        let state = self.read_terminal(&socket, &["terminal", &term, "show"])?;
        let origin_tab = field(&state, "tab_id");
        ensure!(
            state["id"] == term
                && state["running"] == true
                && id(origin_tab, "tab_")
                && state["tab_ids"]
                    .as_array()
                    .is_some_and(|a| a.len() == 1 && a[0] == origin_tab),
            "终端已关闭或存在多重投影"
        );
        matches_dir(field(&state, "cwd"), &self.cwd)
            .then_some(())
            .context(WRONG_DIR)?;
        let origin = if attached {
            self.source_workspace(&socket, &term, origin_tab)?
        } else {
            ensure!(tab["id"] == origin_tab, "终端不在指定标签");
            self.workspace.clone()
        };
        let data = self.read_terminal(&socket, &["agent", "list", "--terminal", &term])?;
        let r = hook(&data, &term).context(NO_SESSION)?;
        ensure!(
            (attached || r["session_id"] == self.session)
                && r["cwd"].as_str().is_none_or(|p| matches_dir(p, &self.cwd)),
            "Agent 的工作区或目录已改变"
        );
        let session = format!("agy:{}", field(&r["extra"], "agent_session_id"));
        let identity = digest(serde_json::to_vec(&(
            self.key(),
            &self.cwd,
            field(tab, "id"),
            local,
            bridge_pid,
            socket_id(&socket)?,
            &r["session_id"],
            origin,
            origin_tab,
            &term,
            &job,
            &r["id"],
            &session,
        ))?);
        let name = clean(field(tab, "name"), 64);
        let name = if !name.is_empty() {
            name
        } else if !crate::agy_title::generic(field(&state, "title")) {
            clean(field(&state, "title"), 64)
        } else {
            crate::agy_title::title(field(&r["extra"], "agent_session_id"), &self.cwd)
        };
        let via = if attached {
            "接入终端"
        } else {
            "本地终端"
        };
        let label = format!("{via} · {name}");
        Ok(Live {
            member: Agent {
                tab: field(tab, "id").into(),
                terminal: Some(local.into()),
                session,
                harness: HARNESS.into(),
                label,
                idle: idle(r, &state),
                identity,
            },
            socket,
            terminal: term,
            job,
            hook_id: field(r, "id").to_owned(),
            last_at: timestamp(&r["extra"]["last_reply_at_ms"]),
            last_reply: field(&r["extra"], "last_reply_text").to_owned(),
        })
    }

    fn confirmed_route(&self, target: &Agent) -> Result<Live> {
        let tabs = self.validate()?;
        let tab = tabs
            .iter()
            .find(|tab| tab["id"] == target.tab)
            .context("Antigravity 终端已移出当前工作区。")?;
        let route = self
            .terminal_agent(tab)
            .context("请检查 Antigravity 的项目、前台程序和会话是否仍然有效。")?;
        let now = &route.member;
        ensure!(
            target.harness == HARNESS
                && now.identity == target.identity
                && now.session == target.session
                && now.terminal == target.terminal,
            "Antigravity 会话或连接已更换，请重新选择。"
        );
        ensure!(now.idle, "Antigravity 正在工作、等待授权或状态不明。");
        ensure!(
            self.validate()?
                .iter()
                .any(|t| t["id"] == target.tab
                    && source_tab(t, now.terminal.as_deref().unwrap_or(""))),
            "成员已离开工作区。"
        );
        Ok(route)
    }

    fn before_send(&self, target: &Agent) -> Result<Live> {
        let before = self.confirmed_route(target)?;
        // The workspace probes can outlast a turn or a process restart.
        // Recheck the exact hook and foreground job before the paste.
        let state = self.read_terminal(&before.socket, &["terminal", &before.terminal, "show"])?;
        let data = self.read_terminal(
            &before.socket,
            &["agent", "list", "--terminal", &before.terminal],
        )?;
        let current = hook(&data, &before.terminal)?;
        ensure!(
            state["id"] == before.terminal
                && state["running"] == true
                && current["id"] == before.hook_id
                && target.session.strip_prefix("agy:")
                    == current["extra"]["agent_session_id"].as_str()
                && timestamp(&current["extra"]["last_reply_at_ms"]) == before.last_at
                && idle(current, &state),
            "Antigravity 对话已变化或正在工作。"
        );
        let process = self.read_terminal(
            &before.socket,
            &["terminal", &before.terminal, "process", "show"],
        )?;
        ensure!(
            trusted_agy(field(&process, "foreground_executable"))
                && matches_dir(field(&process, "foreground_cwd"), &self.cwd)
                && foreground_job(&process)? == before.job,
            "Antigravity 已重启、退出或切换项目，请重新选择。"
        );
        Ok(before)
    }

    pub(super) fn dispatch_terminal(
        &self,
        target: &Agent,
        prompt: &str,
        cancel: &AtomicBool,
    ) -> Result<Receipt> {
        let text = terminal_prompt(prompt).map_err(NotSent)?;
        let before = self.before_send(target).map_err(NotSent)?;
        let key = format!(
            "dr2-agy-{}",
            &digest(serde_json::to_vec(&(
                &target.identity,
                prompt,
                before.last_at
            ))?)[..32]
        );
        let mut cmd = self.terminal_command(&before.socket);
        cmd.args([
            "--idempotency-key",
            &key,
            "terminal",
            &before.terminal,
            "send",
            "--text",
            "-",
            "--wait",
            "idle",
            "--timeout",
            "8m",
        ]);
        let raw = command(&mut cmd, &text, Duration::from_secs(490), Some(cancel))
            .context("未取得 Antigravity 的完成回执，请核对原终端，不自动重发。")?;
        ensure!(!cancel.load(Ordering::Acquire), "已停止等待");
        let receipt: Value = serde_json::from_slice(&raw)?;
        let after = self.confirmed_route(target)?;
        verified_reply(&receipt, &key, &before, &after)
    }
}

// A TUI may exit between the final foreground check and the paste. Keep the
// entire input a single shell no-op if a POSIX login shell takes its place.
// Preserve line breaks inside the JSON string, never paste terminal controls.
fn terminal_prompt(prompt: &str) -> Result<String> {
    ensure!(
        !prompt.trim().is_empty()
            && !prompt
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\t' | '\r')),
        "任务含终端控制符或内容为空。"
    );
    let payload = serde_json::to_string(prompt)?.replace('\'', "\\u0027");
    Ok(format!(
        ": '车头任务。请按以下 JSON 字符串中的要求处理，并保留任务编号。{payload}'"
    ))
}

fn verified_reply(receipt: &Value, key: &str, before: &Live, after: &Live) -> Result<Receipt> {
    let reply = field(receipt, "reply").trim();
    ensure!(
        receipt["terminal"] == before.terminal
            && receipt["harness"] == HARNESS
            && receipt["idempotency_key"] == key
            && receipt["sent"] == true
            && receipt["timed_out"] == false
            && receipt["state"] == "idle"
            && receipt["status"].as_str().is_some_and(ready)
            && receipt["reply_source"] == "hook"
            && before.member.identity == after.member.identity
            && before.terminal == after.terminal
            && before.socket == after.socket
            && after.last_at > before.last_at
            && !reply.is_empty()
            && reply == after.last_reply.trim(),
        "没有核实到本次 Antigravity 的新回复，请查看原终端，未自动重发。"
    );
    Ok(Receipt {
        source: format!("Antigravity · {}", before.member.handle()),
        body: reply.into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::os::unix::net::UnixListener;
    const TERM: &str = "term_1999abcd";

    fn live(at: u64) -> Live {
        Live {
            member: Agent {
                tab: "tab_12341234".into(),
                terminal: Some(TERM.into()),
                session: "agy:12341234".into(),
                label: "QA".into(),
                identity: "test-identity".into(),
                idle: true,
                harness: HARNESS.into(),
            },
            socket: PathBuf::from("/test/cmux-app-rc.sock"),
            terminal: TERM.into(),
            job: Job {
                owner: 101,
                leader: 102,
                started: "test".into(),
            },
            hook_id: "agent_deadbeef".into(),
            last_at: at,
            last_reply: "verified".into(),
        }
    }

    #[test]
    fn receipts_reject_screen_echo_replay_timeouts_and_replacement() {
        let before = live(91);
        let mut after = live(92);
        let r = json!({"terminal":TERM,"harness":HARNESS,"idempotency_key":"test-1","sent":true,
            "timed_out":false,"state":"idle","status":"done","reply_source":"hook","reply":"verified","output":"screen"});
        let check = |r: &Value, end: &Live| verified_reply(r, "test-1", &before, end);
        assert_eq!(check(&r, &after).unwrap().body, "verified");
        for (key, bad) in [
            ("terminal", json!("term_1999abce")),
            ("harness", json!("claude")),
            ("sent", json!(false)),
            ("reply_source", json!("screen")),
            ("state", json!("blocked")),
            ("status", json!("working")),
            ("timed_out", json!(true)),
            ("idempotency_key", json!("test-2")),
            ("reply", json!("other text")),
        ] {
            let mut receipt = r.clone();
            receipt[key] = bad;
            assert!(check(&receipt, &after).is_err(), "{key}");
        }
        assert!(check(&r, &before).is_err());
        after.member.identity = "replacement".into();
        assert!(check(&r, &after).is_err());
    }

    #[test]
    fn hook_rejects_other_terminals_missing_identity_and_duplicates() {
        let a = json!({"source":"hook","session_id":"session_deadbeef","terminal_id":TERM,"id":"agent_1234abcd","status":"idle",
            "extra":{"agent":HARNESS,"agent_session_id":"conv-1234"}});
        assert!(hook(&json!([a]), TERM).is_ok());
        assert!(hook(&json!([a, a]), TERM).is_err());
        assert!(hook(&json!([a]), "term_9999abce").is_err());
        for bad in [
            json!({"agent":"codex","agent_session_id":"conv-1234"}),
            json!({"agent":HARNESS}),
        ] {
            let mut agent = a.clone();
            agent["extra"] = bad;
            assert!(hook(&json!([agent]), TERM).is_err());
        }
    }

    #[test]
    fn no_sending_on_dialog_work_or_conflicting_status() {
        let term = json!({"extra":{"program_status":[{"app":"antigravity","state":"working"}]}});
        assert!(!idle(&json!({"status":"done"}), &term));
        for status in ["working", "blocked", "unknown", "ended", ""] {
            assert!(!idle(&json!({"status":status}), &Value::Null));
            assert!(!idle(
                &json!({"status":"idle","state":status}),
                &Value::Null
            ));
        }
        assert!(idle(&json!({"status":"done","state":"idle"}), &Value::Null));
    }

    #[test]
    fn only_single_terminal_sibling_clients_are_followed() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let sock = tmp.path().join("cmux-app-rc.sock");
        let _listener = UnixListener::bind(&sock).unwrap();
        fs::set_permissions(&sock, fs::Permissions::from_mode(0o600)).unwrap();
        let local = tmp.path().join("cmux-app-dr2-selfhost.sock");
        let cli = "/Applications/cmux RC.app/Contents/Resources/bin/cmux";
        let p = json!({"argv":[cli,"attach","--socket",sock,"--terminal",TERM],"executable":cli,"foreground_executable":cli});
        assert_eq!(attachment(&p, &local).unwrap().1, TERM);
        for (at, wrong) in [
            (0, "/tmp/cmux"),
            (1, "write"),
            (3, "/tmp/other.sock"),
            (4, "--session"),
            (5, "current"),
        ] {
            let mut bad = p.clone();
            bad["argv"][at] = json!(wrong);
            assert!(attachment(&bad, &local).is_err());
        }
        let mut bad = p.clone();
        bad["foreground_executable"] = json!("/bin/zsh");
        assert!(attachment(&bad, &local).is_err());
        fs::set_permissions(&sock, fs::Permissions::from_mode(0o666)).unwrap();
        assert!(attachment(&p, &local).is_err());
    }

    #[test]
    fn paste_preserves_text_and_cannot_execute_as_a_shell_command() {
        let t = tempfile::tempdir().unwrap();
        let goal = "\n' ; touch injected; echo $(touch injected) $HOME `touch injected` &\n中文";
        let payload = terminal_prompt(goal).unwrap();
        let start = payload.find('"').unwrap();
        let decoded: String = serde_json::from_str(&payload[start..payload.len() - 1]).unwrap();
        assert_eq!(decoded, goal);
        assert!(!payload.contains('\n'));
        for shell in ["/bin/sh", "/bin/zsh"] {
            if !Path::new(shell).exists() {
                continue;
            }
            let ok = Command::new(shell)
                .env_clear()
                .current_dir(t.path())
                .args(["-c", &payload])
                .status()
                .unwrap();
            assert!(ok.success() && !t.path().join("injected").exists());
        }
        assert!(terminal_prompt("escape\x1b[201~").is_err());
    }
}
