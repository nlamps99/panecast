mod agy_title;
mod codex_cli;
mod engine;
mod flow;
mod host;
mod memory;
mod model;
mod provider;
mod tasks;
mod turn_price;
mod workers;
mod workspace;

use anyhow::{Context, Result, bail, ensure};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::Write,
    os::unix::{fs::PermissionsExt, process::CommandExt},
    path::{Path, PathBuf},
    process::Command,
};

// The application name is independent of the CLI, protocol and on-disk keys.
const DEFAULT_NAME: &str = "车头";

fn digest(bytes: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn private_dir(path: &Path) -> Result<()> {
    fs::create_dir_all(path)?;
    ensure!(path.symlink_metadata()?.is_dir(), "目录无效");
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    Ok(())
}

fn save(path: &Path, data: &impl Serialize) -> Result<()> {
    let dir = path.parent().context("缺少目录")?;
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut file, data)?;
    file.flush()?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    fs::File::open(dir)?.sync_all()?;
    Ok(())
}

fn main() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    if let [command, id, cwd] = args.as_slice()
        && command == "agy-title"
    {
        println!("{}", agy_title::title(id, Path::new(cwd)));
        return Ok(());
    }
    if args.first().is_some_and(|s| s == "host") {
        let flag = |name: &str| {
            args.windows(2)
                .find(|p| p[0] == name)
                .map(|p| Path::new(&p[1]))
                .context("启动参数缺失")
        };
        return host::run(flag("--daemon-socket")?, flag("--mux-home")?);
    }
    if args.first().is_some_and(|s| s == "--version") {
        println!("DR2 Workspace Chief {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    if args.first().is_some_and(|s| s == "--help" || s == "-h") {
        println!(
            "dr2-chief open  在本工作区新建{DEFAULT_NAME}标签\n\
            dr2-chief       在当前终端对话\n\
            dr2-chief -p '帮助' 发送单条请求\n\
            dr2-chief status [编号]  查看此工作区最新进度\n\
            dr2-chief stop  停止等待当前任务\n\
            dr2-chief shutdown  仅结束此工作区的{DEFAULT_NAME}\n\n{}",
            tasks::HELP
        );
        return Ok(());
    }

    let exe = env::current_exe()?;
    let mut scope = match args.as_slice() {
        [verb, id, cwd] if verb == "prepare-chat" => workspace::Scope::page(id, cwd)?,
        _ => workspace::Scope::current()?,
    };
    let page = scope.is_page();
    scope.interactive = page || args.is_empty();
    if args.as_slice() == ["open"] {
        return scope.open(&exe);
    }
    let root = PathBuf::from(env::var_os("HOME").context("没有用户目录")?).join(".cmux/dr2-chiefs");
    let home = root.join(scope.key());
    if args.first().is_some_and(|v| v == "status") {
        ensure!(args.len() <= 2, "用法  dr2-chief status [编号]");
        println!(
            "{}",
            tasks::status(&home, &scope, args.get(1).map(String::as_str))?
        );
        return Ok(());
    }
    private_dir(&home)?;
    let binding = home.join("workspace.json");
    let previous = binding
        .try_exists()?
        .then(|| workspace::Scope::load(&home))
        .transpose()?;
    // A one-shot question from the CLI must not make a native chat depend on
    // that terminal staying open. A changed project still invalidates drafts.
    let preserve_page = previous.as_ref().is_some_and(|old| {
        old.is_page() && old.cli == scope.cli && old.cwd == scope.cwd && old.socket == scope.socket
    });

    if page {
        save(&binding, &scope)?;
        let prepared = serde_json::json!({"key":scope.key(),"prompts":tasks::PROMPTS});
        println!("{prepared}");
        return Ok(());
    }
    let mut cmd = Command::new(&scope.cli);
    cmd.arg("chief");
    match args.as_slice() {
        [] => {
            eprintln!(
                "{DEFAULT_NAME} · {}  输入「帮助」查看角色与协作结构。",
                scope.label
            );
        }
        [flag, text] if flag == "-p" => {
            cmd.args(["-p", text]);
        }
        [action] if action == "shutdown" || action == "stop" => {
            cmd.arg(action);
        }
        _ => bail!("用法见 dr2-chief --help"),
    }
    // A control request from another pane must not rebind the active project.
    if (args.is_empty() || args[0] == "-p") && !preserve_page {
        save(&binding, &scope)?;
    }
    cmd.arg("--chief-home")
        .arg(&home)
        .env("CMUX_CHIEF_BRAIN_BIN", &exe)
        .env("CMUX_NEXT_MUX_HOST", &exe)
        .env("CMUX_CHIEF_HOME", &home)
        .env("CMUX_NEXT_CHIEF_HOME", &home)
        .env("CMUX_CHIEF_OWN_ACPMUX", "1")
        .env_remove("CMUX_TUI_SOCKET")
        .env_remove("CMUX_TUI_SESSION");
    Err(cmd.exec().into())
}

#[cfg(test)]
mod flow_tests;
