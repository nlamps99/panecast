//! Resolve the CLI for this Mac, independent of the launching shell.
//! Never consult the project, an inherited PATH, or shell startup scripts.
use anyhow::{Result, bail};
use std::{
    env,
    ffi::OsString,
    fs,
    os::unix::fs::{MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};

const SYSTEM_PATH: &str = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";

fn executable(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

pub(crate) fn runtime_path(binary: &Path) -> OsString {
    // nvm and fnm place the node runtime alongside the npm launcher.
    if binary.file_name().is_some_and(|s| s == "codex")
        && let Some(bin) = binary.parent().filter(|p| p.is_absolute())
        && executable(&bin.join("node"))
        && let Ok(path) =
            env::join_paths(std::iter::once(bin.to_owned()).chain(env::split_paths(SYSTEM_PATH)))
    {
        return path;
    }
    SYSTEM_PATH.into()
}

fn node_bins(root: &Path, bin: &str) -> Vec<PathBuf> {
    let mut versions: Vec<_> = fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let name = name.to_str()?;
            let mut parts = name.strip_prefix('v').unwrap_or(name).split('.');
            let number: [u32; 3] = [
                parts.next()?.parse().ok()?,
                parts.next()?.parse().ok()?,
                parts.next()?.parse().ok()?,
            ];
            parts
                .next()
                .is_none()
                .then(|| (number, entry.path().join(bin)))
        })
        .collect();
    versions.sort_unstable_by(|a, b| b.cmp(a));
    versions.into_iter().map(|(_, p)| p).collect()
}

fn candidates(root: &Path, home: Option<&Path>) -> Vec<PathBuf> {
    let mut paths = [
        "opt/homebrew/bin/codex",
        "usr/local/bin/codex",
        "usr/bin/codex",
    ]
    .map(|name| root.join(name))
    .to_vec();
    let home = home.filter(|p| p.is_absolute());
    if let Some(home) = home {
        for bin in [
            ".local/bin",
            ".codex/bin",
            ".npm-global/bin",
            ".volta/bin",
            ".bun/bin",
            "Library/pnpm",
            ".local/share/pnpm",
        ] {
            paths.push(home.join(bin).join("codex"));
        }
        for (versions, bin) in [
            (".nvm/versions/node", "bin"),
            (".local/share/fnm/node-versions", "installation/bin"),
            (
                "Library/Application Support/fnm/node-versions",
                "installation/bin",
            ),
            (".local/share/mise/installs/node", "bin"),
            (".asdf/installs/nodejs", "bin"),
        ] {
            paths.extend(
                node_bins(&home.join(versions), bin)
                    .into_iter()
                    .map(|dir| dir.join("codex")),
            );
        }
    }
    for parent in std::iter::once(root).chain(home) {
        let apps = parent.join("Applications");
        paths.push(apps.join("Codex.app/Contents/Resources/codex"));
        paths.push(
            apps.join("ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"),
        );
    }
    paths
}

fn supports_chat(binary: &Path, timeout: Duration) -> bool {
    let Ok(temp) = tempfile::tempdir() else {
        return false;
    };
    let mut command = crate::workers::confined(binary, temp.path());
    command
        .env("HOME", temp.path())
        .env("CODEX_HOME", temp.path());
    crate::provider::codex_base(&mut command);
    if let Some(volta) = binary.parent().and_then(Path::parent)
        && volta.file_name().is_some_and(|name| name == ".volta")
    {
        command.env("VOLTA_HOME", volta);
    }
    let Ok(bytes) = crate::workers::command(command.arg("--help"), "", timeout, None) else {
        return false;
    };
    let help = String::from_utf8_lossy(&bytes);
    [
        "--ignore-user-config",
        "--ephemeral",
        "--no-read-memories",
        "--no-subagents",
        "--web-search",
    ]
    .iter()
    .all(|flag| help.contains(flag))
}

fn select(paths: Vec<PathBuf>) -> Result<PathBuf> {
    // Do not run another CLI for every model status refresh. Never cache a
    // failure: a new installation must work without restarting the workspace.
    #[derive(PartialEq)]
    struct Verified {
        binary: PathBuf,
        device: u64,
        inode: u64,
        modified: (i64, i64),
    }
    static LAST: Mutex<Option<Verified>> = Mutex::new(None);
    // A freshly installed CLI can take several seconds on the first macOS
    // launch. Leave room for the 2s catalog read within the 12s gateway RPC.
    let deadline = Instant::now() + Duration::from_secs(9);
    let mut found = false;
    for binary in paths {
        if !executable(&binary) {
            continue;
        }
        found = true;
        let Ok(meta) = fs::metadata(&binary) else {
            continue;
        };
        let key = Verified {
            binary: binary.clone(),
            device: meta.dev(),
            inode: meta.ino(),
            modified: (meta.mtime(), meta.mtime_nsec()),
        };
        if LAST.lock().is_ok_and(|last| last.as_ref() == Some(&key)) {
            return Ok(binary);
        }
        let budget = deadline.saturating_duration_since(Instant::now());
        if budget.is_zero() {
            break;
        }
        if supports_chat(&binary, budget.min(Duration::from_secs(7))) {
            if let Ok(mut last) = LAST.lock() {
                *last = Some(key);
            }
            return Ok(binary);
        }
    }
    if !found {
        bail!(
            "这台 Mac 上找不到可执行的 Codex CLI。请在运行车头的 Mac 上安装并登录 Codex CLI，再重发问题，或切换到 Claude Code。"
        );
    }
    bail!(
        "这台 Mac 上的 Codex CLI 无法启动或不支持车头所需的隔离选项。请更新 Codex CLI，确认 codex --version 可以运行后重发问题。"
    )
}

pub(crate) fn resolve() -> Result<PathBuf> {
    let home = env::var_os("HOME").map(PathBuf::from);
    select(candidates(Path::new("/"), home.as_deref()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    const HELP: &str =
        "echo --ignore-user-config --ephemeral --no-read-memories --no-subagents --web-search";
    fn script(path: &Path, command: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, format!("#!/bin/sh\n{command}\n")).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }

    #[test]
    fn empty_mac_rechecks_after_install_and_skips_dead_links_and_old_bundles() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let home = root.join("user");
        let local = home.join(".local/bin/codex");
        fs::create_dir_all(local.parent().unwrap()).unwrap();
        symlink(root.join("missing"), &local).unwrap();
        fs::write(home.join("codex"), "not a program").unwrap();
        let lookup = || select(candidates(root, Some(&home)));
        assert!(lookup().unwrap_err().to_string().contains("找不到可执行"));
        let old = root.join("Applications/Codex.app/Contents/Resources/codex");
        script(&old, "echo --ephemeral --ignore-user-config");
        assert!(lookup().unwrap_err().to_string().contains("隔离选项"));
        let bundled = home.join("Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex");
        script(&bundled, HELP);
        assert_eq!(lookup().unwrap(), bundled);
        let brew = root.join("opt/homebrew/bin/codex");
        script(&brew, HELP);
        assert_eq!(lookup().unwrap(), brew);
        fs::remove_file(&brew).unwrap();
        script(&brew, "exit 1");
        assert_eq!(lookup().unwrap(), bundled);
    }

    #[test]
    fn cold_first_launch_is_not_mistaken_for_an_incompatible_cli() {
        let dir = tempfile::tempdir().unwrap();
        let binary = dir.path().join("bin/codex");
        script(&binary, &format!("/bin/sleep 2.3\n{HELP}"));
        assert_eq!(select(vec![binary.clone()]).unwrap(), binary);
    }

    #[test]
    fn nvm_versions_use_numeric_order_and_their_own_node_for_both_invocations() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let home = root.join("user with spaces");
        let nvm = home.join(".nvm/versions/node");
        script(&nvm.join("v9.22.9/bin/codex"), HELP);
        let new = nvm.join("v22.12.0/bin");
        script(
            &new.join("node"),
            &format!("case \"$*\" in *--help*) {HELP};; *) echo from-nvm;; esac"),
        );
        let binary = new.join("codex");
        fs::write(&binary, "#!/usr/bin/env node\n").unwrap();
        fs::set_permissions(&binary, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(select(candidates(root, Some(&home))).unwrap(), binary);
        let output = crate::workers::confined(&binary, root).output().unwrap();
        assert_eq!(output.stdout, b"from-nvm\n");
    }

    #[test]
    fn fnm_and_user_npm_prefix_are_checked_without_shell_startup_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let home = root.join("home");
        let bin = home
            .join("Library/Application Support/fnm/node-versions/v24.1.0/installation/bin/codex");
        script(&bin, HELP);
        let lookup = || select(candidates(root, Some(&home)));
        assert_eq!(lookup().unwrap(), bin);
        let npm = home.join(".npm-global/bin/codex");
        script(&npm, HELP);
        assert_eq!(lookup().unwrap(), npm);
        assert!(
            !candidates(root, Some(Path::new("relative")))
                .iter()
                .any(|p| p.is_relative())
        );
    }
}
