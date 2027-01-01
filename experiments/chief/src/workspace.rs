use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

use crate::{digest, workers::command};
#[path = "antigravity.rs"]
mod antigravity;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Scope {
    // Derived exclusively from the verified --mux-home argument. Never
    // accept an alternate model directory from a workspace record.
    #[serde(skip)]
    pub(crate) bound_home: Option<PathBuf>,
    pub cli: PathBuf,
    pub socket: PathBuf,
    app_socket: Option<PathBuf>,
    bundle: String,
    tag: String,
    session: String,
    pub workspace: String,
    pub label: String,
    #[serde(default)]
    pub defaults: Option<PathBuf>,
    terminal: String,
    pub cwd: PathBuf,
    #[serde(default)]
    pub interactive: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Agent {
    pub tab: String,
    /// A terminal route names only the placement inside this workspace.
    /// Never deserialize an executable, CLI arguments or a peer socket.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal: Option<String>,
    pub session: String,
    pub harness: String,
    pub label: String,
    pub idle: bool,
    pub identity: String,
}

impl Agent {
    pub fn display_harness(&self) -> &str {
        if self.harness == "antigravity" {
            "Antigravity"
        } else {
            &self.harness
        }
    }

    pub fn handle(&self) -> &str {
        self.identity.get(..10).unwrap_or("无效")
    }
}

// Validate the agent's text before adding any local attribution. A quote
// of the task further down, or a bare ticket with no result, is not a reply.
struct Receipt {
    source: String,
    body: String,
}

/// Only use for a rejected preflight, never after starting a send.
#[derive(Debug)]
pub struct NotSent(anyhow::Error);

impl std::fmt::Display for NotSent {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "未发送。{}", self.0)
    }
}

impl std::error::Error for NotSent {}

impl Receipt {
    fn report(self, marker: Option<&str>) -> Result<String> {
        let body = self.body.trim();
        if let Some(marker) = marker {
            ensure!(
                body.strip_prefix(marker).is_some_and(
                    |tail| tail.starts_with(char::is_whitespace) && !tail.trim().is_empty()
                ),
                "回执须以本次任务编号开头并附上结果。请在原会话核对，未自动重发。"
            );
        }
        ensure!(!body.is_empty(), "未收到结果");
        Ok(format!("{}\n{}", self.source, body))
    }
}

fn field<'a>(obj: &'a Value, k: &str) -> &'a str {
    obj[k].as_str().unwrap_or_default()
}
fn id(s: &str, prefix: &str) -> bool {
    s.strip_prefix(prefix)
        .is_some_and(|v| (8..=64).contains(&v.len()) && v.bytes().all(|x| x.is_ascii_hexdigit()))
}
pub fn clean(s: &str, n: usize) -> String {
    s.chars()
        .filter(|c| !c.is_control() && !matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        .take(n)
        .collect()
}
fn acp(s: &str) -> &str {
    s.strip_prefix("acp:").unwrap_or(s)
}

impl Scope {
    pub fn key(&self) -> String {
        digest(
            serde_json::to_vec(&(&self.bundle, &self.tag, &self.session, &self.workspace))
                .expect("strings"),
        )[..24]
            .to_string()
    }
    pub fn load(home: &Path) -> Result<Self> {
        let mut s: Self = serde_json::from_slice(&fs::read(home.join("workspace.json"))?)?;
        ensure!(
            home.file_name().and_then(|v| v.to_str()) == Some(s.key().as_str()),
            "工作区标识不一致"
        );
        s.bound_home = Some(home.to_path_buf());
        Ok(s)
    }
    pub fn current() -> Result<Self> {
        Self::resolve(None)
    }

    // A native page is attached to a workspace, not a terminal. The Mac's
    // page provider checks membership and closes the view on a move.
    pub fn page(workspace: &str, cwd: &str) -> Result<Self> {
        ensure!(
            id(workspace, "ws_") && Path::new(cwd).is_absolute(),
            "工作区标识或目录无效"
        );
        Self::resolve(Some((workspace, cwd)))
    }

    fn resolve(page: Option<(&str, &str)>) -> Result<Self> {
        let required = |k: &str| {
            env::var(k)
                .ok()
                .filter(|v| !v.is_empty())
                .context("请从 DR2 工作区内的普通终端打开车头。")
        };
        let mut s = Self {
            bound_home: None,
            cli: required("CMUX_TUI_CLI")?.into(),
            socket: required("CMUX_TUI_SOCKET")?.into(),
            defaults: env::var_os("CMUX_CHIEF_HOME")
                .map(PathBuf::from)
                .filter(|p| p.is_absolute()),
            app_socket: env::var_os("CMUX_SOCKET_PATH").map(PathBuf::from),
            terminal: if page.is_some() {
                String::new()
            } else {
                required("CMUX_TUI_TERMINAL_ID")?
            },
            bundle: required("CMUX_BUNDLE_ID")?,
            tag: env::var("CMUX_TAG").unwrap_or_default(),
            session: String::new(),
            workspace: String::new(),
            label: String::new(),
            interactive: page.is_some(),
            cwd: match page {
                Some((_, folder)) => Path::new(folder).canonicalize()?,
                None => env::current_dir()?.canonicalize()?,
            },
        };
        ensure!(
            s.cli.is_absolute()
                && s.socket.is_absolute()
                && s.cwd.is_dir()
                && (page.is_some() || id(&s.terminal, "term_")),
            "缺少可核实的 DR2 终端"
        );
        let target = page.map_or("current", |(workspace, _)| workspace);
        let ws = s.query(&["workspace", target, "show"])?;
        if page.is_some() {
            ensure!(field(&ws, "id") == target, "工作区已关闭或重建");
        }
        s.workspace = field(&ws, "id").into();
        s.session = field(&ws, "session_id").into();
        s.label = clean(field(&ws, "name"), 60);
        s.validate()?;
        Ok(s)
    }

    fn cmux(&self) -> Command {
        let mut c = Command::new(&self.cli);
        c.env_clear()
            .env(
                "PATH",
                "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
            )
            .env("HOME", env::var_os("HOME").unwrap_or_default())
            .env("CMUX_TUI_CLI", &self.cli)
            .env("CMUX_BUNDLED_CLI_PATH", &self.cli)
            .env("CMUX_BIN", &self.cli)
            .env("CMUX_TUI_SOCKET", &self.socket)
            .env("CMUX_BUNDLE_ID", &self.bundle)
            .env("CMUX_TAG", &self.tag)
            .env("LC_ALL", "en_US.UTF-8");
        if !self.terminal.is_empty() {
            c.env("CMUX_TUI_TERMINAL_ID", &self.terminal);
        }
        if let Some(a) = &self.app_socket {
            c.env("CMUX_SOCKET_PATH", a);
        }
        if !self.workspace.is_empty() {
            c.env("CMUX_WORKSPACE_ID", &self.workspace);
        }
        c.arg("--json");
        c
    }

    fn query(&self, args: &[&str]) -> Result<Value> {
        let output = command(self.cmux().args(args), "", Duration::from_secs(8), None)
            .context("无法访问当前工作区，请在 DR2 原工作区重新打开车头")?;
        Ok(serde_json::from_slice(&output)?)
    }

    pub fn open(&self, exe: &Path) -> Result<()> {
        let output = self
            .cmux()
            .args([
                "tab",
                "create",
                "terminal",
                "--workspace",
                &self.workspace,
                "--name",
                crate::DEFAULT_NAME,
                "--cwd",
            ])
            .arg(&self.cwd)
            .arg("--")
            .arg(exe)
            .output()?;
        ensure!(
            output.status.success(),
            "无法创建车头标签，直接运行 dr2-chief 可在本终端打开"
        );
        println!("已在「{}」新建车头标签。", self.label);
        Ok(())
    }

    pub fn is_page(&self) -> bool {
        self.interactive && self.terminal.is_empty()
    }

    // No query uses the focused workspace. A missing/moved caller invalidates the binding.
    pub fn validate(&self) -> Result<Vec<Value>> {
        ensure!(
            id(&self.workspace, "ws_")
                && id(&self.session, "session_")
                && (self.is_page() || id(&self.terminal, "term_")),
            "工作区标识无效"
        );
        let ws = self.query(&["workspace", &self.workspace, "show"])?;
        ensure!(
            field(&ws, "id") == self.workspace && field(&ws, "session_id") == self.session,
            "工作区已关闭或重建"
        );
        let tabs = self.query(&["tab", "list", "--workspace", &self.workspace])?;
        let rows = tabs.as_array().context("没有工作区标签")?;
        ensure!(
            self.is_page()
                || rows.iter().any(|t| field(t, "content_kind") == "terminal"
                    && field(t, "content_id") == self.terminal),
            "车头标签已移出原工作区，请重新打开"
        );
        Ok(rows.clone())
    }

    pub fn roster(&self) -> Result<Vec<Agent>> {
        self.roster_with_hints().map(|(rows, _)| rows)
    }

    pub fn roster_with_hints(&self) -> Result<(Vec<Agent>, String)> {
        // "agent who --workspace" itself obtains a whole-session snapshot on this DR2
        // build. Only request a small status projection for IDs on the scoped tab list.
        let tabs = self.validate()?;
        let mut selected = Vec::new();
        let mut hints = Vec::new();
        for tab in &tabs {
            if field(tab, "content_kind") == "terminal" {
                // An unsupported shell or an unavailable hook cannot prevent
                // discovery of other members of the workspace.
                match self.terminal_agent(tab) {
                    Ok(row) => selected.push(row.member),
                    Err(e) => {
                        if let Some(hint) = e.downcast_ref::<antigravity::RosterHint>() {
                            hints.push((tab, hint.0));
                        }
                    }
                }
                continue;
            }
            let Some(agent) = on_tab(&self.workspace, tab) else {
                continue;
            };
            let Ok(info) = self.query(&[
                "acp",
                "session",
                "info",
                field(agent, "session").trim_start_matches("acp:"),
                "--fields",
                "sessionId,agentSessionId,harness,status,createdAt",
            ]) else {
                continue;
            };
            if let Some(row) = bind(tab, agent, &info) {
                selected.push(row);
            }
        }
        // Ignore a response if a tab was moved or rebound during the status lookup.
        let mut notes = Vec::new();
        if !selected.is_empty() || !hints.is_empty() {
            let current = self.validate()?;
            for (old, hint) in hints {
                if !notes.contains(&hint)
                    && current.iter().any(|tab| {
                        tab["id"] == old["id"]
                            && tab["content_kind"] == "terminal"
                            && tab["content_id"] == old["content_id"]
                    })
                {
                    notes.push(hint);
                }
            }
            selected.retain(|row| {
                current.iter().any(|tab| {
                    field(tab, "id") == row.tab
                        && match &row.terminal {
                            Some(id) => {
                                field(tab, "content_kind") == "terminal"
                                    && field(tab, "content_id") == id
                            }
                            None => on_tab(&self.workspace, tab)
                                .is_some_and(|agent| acp(field(agent, "session")) == row.session),
                        }
                })
            });
        }
        Ok((selected, notes.join("\n")))
    }

    pub fn dispatch_step(
        &self,
        target: &Agent,
        marker: &str,
        prompt: &str,
        cancel: &std::sync::atomic::AtomicBool,
    ) -> Result<String> {
        let numbered =
            format!("{marker} 回复请以 {marker} 开头，空一格或换行后写出结果。\n{prompt}");
        self.dispatch(target, &numbered, cancel)?
            .report(Some(marker))
    }

    pub fn dispatch_timer(
        &self,
        target: &Agent,
        id: &str,
        note: &str,
        cancel: &std::sync::atomic::AtomicBool,
    ) -> Result<String> {
        // Native chat gives us a per-message receipt for the exact note.
        // A terminal hook reports only the most recent turn on that terminal.
        if target.terminal.is_some() {
            return self.dispatch_step(target, &format!("[DR2-timer-{id}]"), note, cancel);
        }
        self.dispatch(target, note, cancel)?.report(None)
    }

    fn dispatch(
        &self,
        target: &Agent,
        prompt: &str,
        cancel: &std::sync::atomic::AtomicBool,
    ) -> Result<Receipt> {
        if target.terminal.is_some() {
            return self.dispatch_terminal(target, prompt, cancel);
        }
        let authorized = || -> Result<()> {
            let roster = self.roster()?;
            let mut matches = roster.iter().filter(|a| a.session == target.session);
            let a = matches.next().context("会话已离开本工作区")?;
            ensure!(
                a.tab == target.tab && a.identity == target.identity && matches.next().is_none(),
                "会话已替换或存在重复绑定"
            );
            Ok(())
        };
        let mut cmd = self.cmux();
        cmd.args([
            "chat",
            "send",
            &target.session,
            "--on",
            "here",
            "--wait",
            "--timeout",
            "8m",
            "-",
        ]);
        let rows = self.roster()?;
        ensure!(
            rows.iter().filter(|x| x.session == target.session).count() == 1
                && rows.iter().any(|x| x.session == target.session
                    && x.tab == target.tab
                    && x.identity == target.identity
                    && x.idle),
            "目标会话已变化或忙碌，未发送。"
        );
        let raw = command(&mut cmd, prompt, Duration::from_secs(490), Some(cancel))?;
        authorized()?;
        let data: Value = serde_json::from_slice(&raw)?;
        ensure!(
            acp(field(&data, "session_id")) == target.session,
            "回执来源不一致"
        );
        ensure!(
            data["sent"] == true
                && data["turn"]["status"] == "completed"
                && !field(&data, "message_id").is_empty(),
            "缺少本次投递或完成回执"
        );
        if let Some(ws) = data["workspace_id"].as_str() {
            ensure!(ws == self.workspace, "回执工作区不一致");
        }
        Ok(Receipt {
            source: format!("{} · {}", target.harness, field(&data, "message_id")),
            body: field(&data, "reply").into(),
        })
    }
}

fn on_tab<'a>(workspace: &str, t: &'a Value) -> Option<&'a Value> {
    if field(t, "content_kind") != "conversation"
        || field(&t["extra"]["conversation"], "page") == "home-dock"
        || t["workspace_id"]
            .as_str()
            .is_some_and(|wid| wid != workspace)
        || !id(field(t, "id"), "tab_")
    {
        return None;
    }
    let agent = [
        &t["extra"]["agent"],
        &t["agent"],
        &t["extra"]["conversation"]["agent_session"],
    ]
    .into_iter()
    .find(|a| a.is_object())?;
    let session = acp(field(agent, "session"));
    if !matches!(field(agent, "harness"), "codex" | "claude" | "antigravity")
        || agent["bound"] == false
        || !agent["host"].is_null()
        || session.replace('-', "").len() != 32
        || session.len() > 36
        || !session.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
        || session.starts_with('-')
        || t["agent_session"]
            .as_str()
            .is_some_and(|s| acp(s) != session)
    {
        return None;
    }
    Some(agent)
}

fn bind(t: &Value, agent: &Value, info: &Value) -> Option<Agent> {
    let tab = field(t, "id");
    let session = acp(field(agent, "session"));
    let harness = field(agent, "harness");
    if field(info, "sessionId") != session
        || field(info, "harness") != harness
        || matches!(field(info, "status"), "closed" | "ended")
    {
        return None;
    }
    let identity = digest(
        serde_json::to_vec(&(
            tab,
            session,
            harness,
            &info["agentSessionId"],
            &info["createdAt"],
            &t["content_id"],
        ))
        .ok()?,
    );
    Some(Agent {
        terminal: None,
        tab: tab.into(),
        session: session.into(),
        harness: harness.into(),
        idle: matches!(field(info, "status"), "idle" | "ready"),
        identity,
        label: clean(field(t, "name"), 70),
    })
}

#[cfg(test)]
#[test]
fn antigravity_native_chat_keeps_standard_dispatch_and_legacy_members_decode() {
    let tab = serde_json::json!({"workspace_id":"ws_a","id":"tab_12341234","content_kind":"conversation",
        "extra":{"agent":{"harness":"antigravity","session":"acp:00000000-1111-2222-3333-444444444444"}}});
    let a = on_tab("ws_a", &tab).unwrap();
    let info = serde_json::json!({"sessionId":"00000000-1111-2222-3333-444444444444","status":"ready","harness":"antigravity"});
    let member = bind(&tab, a, &info).unwrap();
    assert!(member.terminal.is_none() && member.idle);
    let mut old = serde_json::to_value(&member).unwrap();
    assert!(old.get("terminal").is_none());
    old["harness"] = "codex".into();
    assert!(
        serde_json::from_value::<Agent>(old)
            .unwrap()
            .terminal
            .is_none()
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::atomic::AtomicBool;
    fn test_scope(dir: &Path) -> Scope {
        Scope {
            bound_home: None,
            cli: dir.join("fake-cmux"),
            socket: dir.join("d.sock"),
            defaults: None,
            app_socket: None,
            bundle: "dr2".into(),
            tag: "test".into(),
            session: "session_aaababab".into(),
            workspace: "ws_abababab".into(),
            terminal: "term_aabbccdd".into(),
            label: "login".into(),
            interactive: false,
            cwd: dir.to_owned(),
        }
    }
    #[test]
    fn model_control_and_chat_read_the_same_verified_workspace_directory() {
        let fixture = tempfile::tempdir().unwrap();
        let scope = test_scope(fixture.path());
        let home = fixture.path().join(scope.key());
        fs::create_dir_all(home.join("optchat")).unwrap();
        let mut record = serde_json::to_value(&scope).unwrap();
        record["bound_home"] = json!(fixture.path().join("other"));
        fs::write(home.join("workspace.json"), record.to_string()).unwrap();
        let active = Scope::load(&home).unwrap();
        assert_eq!(active.bound_home.as_deref(), Some(home.as_path()));
        assert!(
            serde_json::to_value(&active)
                .unwrap()
                .get("bound_home")
                .is_none()
        );
        let choice = json!({"harness":"codex","model":"fixture-workspace-only","effort":"high"});
        fs::write(home.join("optchat/engine.json"), choice.to_string()).unwrap();
        let engine = crate::model::for_scope(&active).unwrap();
        assert_eq!(serde_json::to_value(engine).unwrap(), choice);
    }

    #[test]
    fn names_never_decide_ownership() {
        let mut a = test_scope(Path::new("/tmp"));
        let first = a.key();
        a.label = "renamed".into();
        a.terminal.clear();
        a.interactive = true;
        assert!(a.is_page());
        assert_eq!(first, a.key());
        assert_eq!(first, a.key());
        a.workspace = "ws_bbbbbbbb".into();
        assert_ne!(first, a.key());
        a.workspace = "ws_abababab".into();
        a.session = "session_bbbbbbbb".into();
        assert_ne!(first, a.key());
    }

    #[test]
    fn receipts_require_a_leading_ticket_with_a_result() {
        let marker = "[DR2-123-1]";
        let check = |text: &str| {
            Receipt {
                source: marker.into(),
                body: text.into(),
            }
            .report(Some(marker))
        };
        for text in ["[DR2-123-1] 正文", "  [DR2-123-1]\r\n正文"] {
            assert!(check(text).is_ok());
        }
        for text in [
            "",
            "只有正文",
            "[DR2-123-1]",
            "[DR2-123-1] \n ",
            "[DR2-123-1]suffix",
            "[DR2-other-1] 另一份结果\n引用 [DR2-123-1]",
            "上次任务 [DR2-123-1] 完成",
        ] {
            assert!(check(text).is_err(), "{text:?}");
        }
    }

    #[test]
    fn reject_other_workspace_and_remote_or_conflicting_sessions() {
        let mut t = json!({"workspace_id":"ws_a","id":"tab_ffaabbcc","content_kind":"conversation",
            "extra":{"agent":{"harness":"codex","session":"acp:00000000-1111-2222-3333-444444444444"}}});
        assert!(on_tab("ws_a", &t).is_some());
        assert!(on_tab("ws_b", &t).is_none());
        t["extra"]["agent"]["host"] = json!("peer");
        assert!(on_tab("ws_a", &t).is_none());
        t["extra"]["agent"]["host"] = Value::Null;
        t["agent_session"] = json!("stale");
        assert!(on_tab("ws_a", &t).is_none());
        t["agent_session"] = Value::Null;
        t["extra"]["agent"]["bound"] = json!(false);
        assert!(on_tab("ws_a", &t).is_none());
    }

    #[test]
    fn scope_checked_before_dispatch_and_before_exposing_receipt() {
        let dir = tempfile::tempdir().unwrap();
        let scope = test_scope(dir.path());
        fs::write(&scope.cli,r#"#!/usr/bin/python3 -I
import json,sys
from pathlib import Path
base=Path(__file__).parent
args=sys.argv[1:]
assert args.pop(0)=='--json'
state=(base/'state').read_text()
sid='aaaa1111-2222-3333-4444-555555555555'
if args==['workspace','ws_abababab','show']:
 out={'id':'ws_abababab','session_id':'session_aaababab'}
elif args==['tab','list','--workspace','ws_abababab']:
 out=[{'content_kind':'terminal','content_id':'term_aabbccdd'}]
 if state!='moved':
  out+= [{'content_kind':'conversation','id':'tab_aaaabbbb','name':'Login','extra':{'agent':{'session':sid,'harness':'codex'}}}]
elif args[:4]==['acp','session','info',sid]:
 out={'sessionId':sid,'agentSessionId':'new' if state=='replaced' else 'original','harness':'codex','status':'running' if state=='busy' else 'ready'}
elif args[:3]==['chat','send',sid]:
 with (base/'sends').open('a') as f: f.write(sys.stdin.read()+'\n')
 if state=='moves-during': (base/'state').write_text('moved')
 out={'sent':True,'message_id':'msg_1','turn':{'status':'completed'},'reply':'result-1','session_id':sid}
else: raise AssertionError(args)
print(json.dumps(out))
"#).unwrap();
        fs::set_permissions(&scope.cli, fs::Permissions::from_mode(0o700)).unwrap();
        let state = dir.path().join("state");
        fs::write(&state, "ready").unwrap();
        let target = scope.roster().unwrap().remove(0);
        let cancel = AtomicBool::new(false);
        for mode in ["busy", "replaced", "moved"] {
            fs::write(&state, mode).unwrap();
            assert!(scope.dispatch(&target, "forbidden", &cancel).is_err());
        }
        assert!(!dir.path().join("sends").exists());
        fs::write(&state, "ready").unwrap();
        assert!(
            scope
                .dispatch(&target, "run-1", &cancel)
                .unwrap()
                .body
                .contains("result-1")
        );
        // A timer sends only the exact confirmed text to the verified session.
        let book = crate::memory::Book::open(dir.path(), &scope).unwrap();
        book.timer("1m timed-test", Some(&target)).unwrap();
        let due = chrono::Local::now() + chrono::TimeDelta::minutes(2);
        let mut wake = book.claim(due).unwrap().unwrap();
        let report = scope
            .dispatch_timer(wake.agent.as_ref().unwrap(), wake.id(), &wake.note, &cancel)
            .unwrap();
        book.dispatched(&mut wake, &report).unwrap();
        assert!(book.outgoing().unwrap().unwrap().1.contains("result-1"));
        assert!(book.claim(due).unwrap().is_none());
        fs::write(&state, "moves-during").unwrap();
        assert!(scope.dispatch(&target, "run-2", &cancel).is_err());
        assert_eq!(
            fs::read_to_string(dir.path().join("sends")).unwrap(),
            "run-1\ntimed-test\nrun-2\n"
        );
    }
}
