//! Folder sync, this Mac's side (client/src/sync). The page decides what to
//! copy; this lists, reads, writes and moves to the Trash inside folders the
//! person chose in a folder panel or that the app made under ~/Panecast 同步.
//! The page names a folder by its id, never by path, so it cannot reach any
//! other place on the disk. Paths inside are relative, links are never listed
//! or followed, and every change is checked against what the page saw
//! (`expect`), so a file edited in between is not overwritten or deleted.

use base64::Engine;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const MAX_ENTRIES: usize = 20_000;
pub const MAX_FILE_BYTES: u64 = 100 * 1024 * 1024;
const MAX_CHUNK_BYTES: usize = 4 * 1024 * 1024;
const MAX_STORED_BYTES: usize = 32 * 1024 * 1024;
const TEMP_PREFIX: &str = ".panecast-sync-";
/// The folder the app makes for a new pair when the person does not choose one.
pub const DEFAULT_PARENT: &str = "Panecast 同步";

#[cfg(target_os = "macos")]
const NOFOLLOW: i32 = libc::O_NOFOLLOW_ANY;
#[cfg(all(unix, not(target_os = "macos")))]
const NOFOLLOW: i32 = libc::O_NOFOLLOW;

#[derive(Debug, Serialize, PartialEq)]
pub struct SyncError {
    pub code: &'static str,
    pub message: String,
}

impl SyncError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
    fn conflict() -> Self {
        Self::new("sync_conflict", "文件在这期间改过了")
    }
    fn io(error: std::io::Error) -> Self {
        match error.kind() {
            std::io::ErrorKind::NotFound => Self::new("not_found", "文件不见了"),
            std::io::ErrorKind::PermissionDenied => Self::new("forbidden", "没有权限读写这个文件"),
            _ if error.raw_os_error() == Some(62) => Self::new("forbidden", "路径里有链接，不同步"),
            _ => Self::new("sync_failed", error.to_string()),
        }
    }
}

type Result<T> = std::result::Result<T, SyncError>;

fn invalid(message: &str) -> SyncError {
    SyncError::new("invalid_params", message)
}

/// The folders the page may name, by id, and where their state is kept.
pub struct FolderSync {
    /// `<app data>/sync`: roots.json (written only here), pairs.json and state-*.json (the page's).
    pub dir: PathBuf,
    /// Chunks of files on their way in.
    pub parts: PathBuf,
    pub home: PathBuf,
    lock: Mutex<()>,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct State {
    pub size: u64,
    pub mtime_ms: u64,
}

fn state_of(meta: &fs::Metadata) -> State {
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    State { size: meta.len(), mtime_ms }
}

fn expectation(value: &Value) -> Result<Option<State>> {
    if value.is_null() {
        return Ok(None);
    }
    let size = value.get("size").and_then(Value::as_u64);
    let mtime_ms = value.get("mtime_ms").and_then(Value::as_u64);
    match (size, mtime_ms) {
        (Some(size), Some(mtime_ms)) => Ok(Some(State { size, mtime_ms })),
        _ => Err(invalid("缺少文件状态")),
    }
}

/// `path` relative to a root: no empty, `.`, `..` or temp parts.
pub fn parts(path: &str) -> Result<Vec<String>> {
    if path.is_empty() || path.len() > 4096 || path.contains('\0') || path.starts_with('/') {
        return Err(invalid("文件路径无效"));
    }
    let parts: Vec<String> = path.split('/').map(str::to_string).collect();
    if parts.iter().any(|p| p.is_empty() || p == "." || p == ".." || p.starts_with(TEMP_PREFIX)) {
        return Err(invalid("文件路径无效"));
    }
    Ok(parts)
}

/// `*` and `?` in names, as the gateway matches them (folder-sync.mjs).
pub fn glob(pattern: &str, name: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let n: Vec<char> = name.chars().collect();
    let (mut pi, mut ni, mut star, mut mark) = (0, 0, None, 0);
    while ni < n.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == n[ni]) {
            pi += 1;
            ni += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            mark = ni;
            pi += 1;
        } else if let Some(s) = star {
            pi = s + 1;
            mark += 1;
            ni = mark;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn random_id() -> String {
    let mut bytes = [0u8; 9];
    let _ = getrandom::fill(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn valid_key(key: &str) -> bool {
    key == "pairs"
        || key
            .strip_prefix("state-")
            .is_some_and(|id| !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
}

#[cfg(unix)]
fn open_nofollow(path: &Path) -> std::io::Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    fs::OpenOptions::new().read(true).custom_flags(NOFOLLOW | libc::O_NONBLOCK).open(path)
}

#[cfg(not(unix))]
fn open_nofollow(path: &Path) -> std::io::Result<fs::File> {
    fs::File::open(path)
}

impl FolderSync {
    pub fn new(dir: PathBuf, parts: PathBuf, home: PathBuf) -> Self {
        Self { dir, parts, home, lock: Mutex::new(()) }
    }

    fn roots(&self) -> BTreeMap<String, String> {
        fs::read(self.dir.join("roots.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .and_then(|v| v.get("roots").cloned())
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default()
    }

    fn save_roots(&self, roots: &BTreeMap<String, String>) -> Result<()> {
        fs::create_dir_all(&self.dir).map_err(SyncError::io)?;
        let temp = self.dir.join(format!("roots.json.{}", random_id()));
        fs::write(&temp, serde_json::to_vec_pretty(&json!({ "roots": roots })).unwrap()).map_err(SyncError::io)?;
        fs::rename(&temp, self.dir.join("roots.json")).map_err(SyncError::io)
    }

    /// A folder the person may sync: a real folder under home (not home itself) or on another disk, not one holding settings.
    pub fn allowed(&self, path: &Path) -> Result<PathBuf> {
        let real = fs::canonicalize(path).map_err(|_| SyncError::new("not_found", "没有这个文件夹"))?;
        if !real.is_dir() {
            return Err(invalid("这不是文件夹"));
        }
        let home = fs::canonicalize(&self.home).unwrap_or_else(|_| self.home.clone());
        let under_home = real.starts_with(&home) && real != home;
        let on_volume = real.starts_with("/Volumes") && real.components().count() > 3;
        if !under_home && !on_volume {
            return Err(SyncError::new("forbidden", "只能同步个人文件夹或外接磁盘里的文件夹"));
        }
        if under_home {
            let first = real.strip_prefix(&home).ok().and_then(|r| r.components().next()).map(|c| c.as_os_str().to_string_lossy().into_owned());
            if let Some(first) = first {
                if ["Library", ".ssh", ".cmuxremote", ".config", ".Trash"].contains(&first.as_str()) {
                    return Err(SyncError::new("forbidden", format!("不能同步 ~/{first} 里的文件")));
                }
            }
        }
        Ok(real)
    }

    /// Adds a folder the person chose; the same folder keeps its id.
    pub fn register(&self, path: &Path) -> Result<Value> {
        let real = self.allowed(path)?;
        let _guard = self.lock.lock().unwrap();
        let mut roots = self.roots();
        let shown = real.to_string_lossy().into_owned();
        if let Some((id, _)) = roots.iter().find(|(_, p)| **p == shown) {
            return Ok(json!({ "id": id, "path": shown }));
        }
        let id = random_id();
        roots.insert(id.clone(), shown.clone());
        self.save_roots(&roots)?;
        Ok(json!({ "id": id, "path": shown }))
    }

    /// Makes ~/Panecast 同步/<name> (a new one if that name holds files already) and adds it.
    pub fn create(&self, name: &str) -> Result<Value> {
        let clean: String = name
            .chars()
            .map(|c| if c == '/' || c == ':' || c.is_control() { '-' } else { c })
            .collect::<String>()
            .trim()
            .trim_start_matches('.')
            .chars()
            .take(80)
            .collect();
        let clean = if clean.is_empty() { "同步".to_string() } else { clean };
        let parent = self.home.join(DEFAULT_PARENT);
        fs::create_dir_all(&parent).map_err(SyncError::io)?;
        for n in 1..100 {
            let candidate = parent.join(if n == 1 { clean.clone() } else { format!("{clean} {n}") });
            match fs::symlink_metadata(&candidate) {
                Err(_) => {
                    fs::create_dir(&candidate).map_err(SyncError::io)?;
                    return self.register(&candidate);
                }
                Ok(meta) if meta.is_dir() && fs::read_dir(&candidate).map(|mut d| d.next().is_none()).unwrap_or(false) => {
                    return self.register(&candidate);
                }
                Ok(_) => continue,
            }
        }
        Err(SyncError::new("sync_failed", "同名文件夹太多"))
    }

    pub fn forget(&self, id: &str) -> Result<()> {
        let _guard = self.lock.lock().unwrap();
        let mut roots = self.roots();
        if roots.remove(id).is_some() {
            self.save_roots(&roots)?;
        }
        Ok(())
    }

    pub fn list_roots(&self) -> Value {
        Value::Array(
            self.roots()
                .into_iter()
                .map(|(id, path)| json!({ "id": id, "path": path, "exists": Path::new(&path).is_dir() }))
                .collect(),
        )
    }

    /// The root of `id`, which must still be a real folder where it was chosen.
    pub fn root(&self, id: &str) -> Result<PathBuf> {
        let path = self.roots().get(id).cloned().ok_or_else(|| SyncError::new("not_found", "这个同步文件夹已经移除"))?;
        let path = PathBuf::from(path);
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_dir() => Ok(path),
            _ => Err(SyncError::new("root_missing", format!("找不到本机文件夹 {}", path.display()))),
        }
    }

    pub fn scan(&self, id: &str, exclude: &[String]) -> Result<Value> {
        let root = self.root(id)?;
        let mut entries = Vec::new();
        let mut queue = vec![String::new()];
        let mut truncated = false;
        while let Some(folder) = queue.pop() {
            let dir = if folder.is_empty() { root.clone() } else { root.join(&folder) };
            // A folder that cannot be read stops the round: its files would look deleted.
            let listed = match fs::read_dir(&dir) {
                Ok(listed) => listed,
                Err(_) if folder.is_empty() => return Err(SyncError::new("root_missing", "本机文件夹不见了")),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(SyncError::new("scan_failed", format!("读不出文件夹 {folder}：{e}"))),
            };
            for entry in listed {
                let entry = entry.map_err(|e| SyncError::new("scan_failed", format!("读不出文件夹 {folder}：{e}")))?;
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.starts_with(TEMP_PREFIX) || name.contains('\\') || exclude.iter().any(|p| glob(p, &name)) {
                    continue;
                }
                let kind = match entry.file_type() {
                    Ok(kind) => kind,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                    Err(e) => return Err(SyncError::new("scan_failed", format!("读不出 {name}：{e}"))),
                };
                let path = if folder.is_empty() { name } else { format!("{folder}/{name}") };
                if entries.len() >= MAX_ENTRIES {
                    truncated = true;
                    break;
                }
                if kind.is_symlink() {
                    // Listed as a link, never followed: the page leaves it (and what was under it) alone.
                    entries.push(json!({ "path": path, "link": true }));
                } else if kind.is_dir() {
                    entries.push(json!({ "path": path, "dir": true }));
                    queue.push(path);
                } else if kind.is_file() {
                    let meta = match entry.metadata() {
                        Ok(meta) => meta,
                        Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                        Err(e) => return Err(SyncError::new("scan_failed", format!("读不出 {path}：{e}"))),
                    };
                    let state = state_of(&meta);
                    #[cfg_attr(not(unix), allow(unused_mut))]
                    let mut item = json!({ "path": path, "size": state.size, "mtime_ms": state.mtime_ms });
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        if meta.permissions().mode() & 0o100 != 0 {
                            item["exec"] = json!(true);
                        }
                    }
                    entries.push(item);
                }
            }
            if truncated {
                break;
            }
        }
        Ok(json!({ "root": root.to_string_lossy(), "entries": entries, "truncated": truncated }))
    }

    /// Opens a file of the root, checked against `expect`.
    fn open_file(&self, root: &Path, path: &str, expect: Option<State>) -> Result<(fs::File, State)> {
        let file = open_nofollow(&root.join(parts(path)?.join("/"))).map_err(SyncError::io)?;
        let meta = file.metadata().map_err(SyncError::io)?;
        if !meta.is_file() {
            return Err(SyncError::new("sync_conflict", "这里现在不是文件"));
        }
        let state = state_of(&meta);
        if expect.is_some_and(|e| e != state) {
            return Err(SyncError::conflict());
        }
        Ok((file, state))
    }

    /// `compress`: the other side takes `deflate-raw`; a chunk worth compressing goes compressed.
    pub fn read(&self, id: &str, path: &str, offset: u64, length: usize, expect: &Value, compress: bool) -> Result<Value> {
        if length == 0 || length > MAX_CHUNK_BYTES {
            return Err(invalid("读取范围无效"));
        }
        let root = self.root(id)?;
        let (mut file, state) = self.open_file(&root, path, expectation(expect)?)?;
        if state.size > MAX_FILE_BYTES {
            return Err(SyncError::new("too_large", "文件太大，不同步"));
        }
        let wanted = length.min(state.size.saturating_sub(offset) as usize);
        let mut data = vec![0u8; wanted];
        file.seek(SeekFrom::Start(offset)).map_err(SyncError::io)?;
        file.read_exact(&mut data).map_err(|_| SyncError::new("sync_conflict", "文件正在变化"))?;
        let packed = if compress && compressible(path, &data) { deflate(&data).filter(|p| p.len() * 10 < data.len() * 9) } else { None };
        let mut reply = json!({
            "data_base64": base64::engine::general_purpose::STANDARD.encode(packed.as_deref().unwrap_or(&data)),
            "size": state.size, "mtime_ms": state.mtime_ms,
            "done": offset + wanted as u64 >= state.size,
        });
        if packed.is_some() {
            reply["encoding"] = json!("deflate-raw");
        }
        Ok(reply)
    }

    pub fn hash(&self, id: &str, path: &str, expect: &Value) -> Result<Value> {
        let root = self.root(id)?;
        let (mut file, state) = self.open_file(&root, path, expectation(expect)?)?;
        let mut digest = Sha256::new();
        let mut buffer = vec![0u8; 1024 * 1024];
        loop {
            let read = file.read(&mut buffer).map_err(SyncError::io)?;
            if read == 0 {
                break;
            }
            digest.update(&buffer[..read]);
        }
        let hex: String = digest.finalize().iter().map(|b| format!("{b:02x}")).collect();
        Ok(json!({ "sha256": hex, "size": state.size, "mtime_ms": state.mtime_ms }))
    }

    /// Makes each folder of `parts` under the root, never through a link.
    fn folders(&self, root: &Path, parts: &[String]) -> Result<()> {
        let mut current = root.to_path_buf();
        for part in parts {
            current.push(part);
            match fs::symlink_metadata(&current) {
                Ok(meta) if meta.is_dir() => {}
                Ok(meta) if meta.file_type().is_symlink() => return Err(SyncError::new("forbidden", "路径里有链接，不同步")),
                Ok(_) => return Err(SyncError::new("sync_conflict", "这里已经有同名文件")),
                Err(_) => match fs::create_dir(&current) {
                    Ok(()) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && current.is_dir() => {}
                    Err(e) => return Err(SyncError::io(e)),
                },
            }
        }
        Ok(())
    }

    pub fn mkdir(&self, id: &str, path: &str) -> Result<Value> {
        let root = self.root(id)?;
        self.folders(&root, &parts(path)?)?;
        Ok(json!({ "ok": true }))
    }

    /// One chunk of a file coming here; the last one puts the file in place if
    /// what is there is still `expect` (null: nothing). Returns its new state.
    /// `quarantine`: the file comes from a window someone shared; macOS checks it before anything runs it.
    #[allow(clippy::too_many_arguments)]
    pub fn write(&self, id: &str, path: &str, upload_id: &str, offset: u64, data_base64: &str, encoding: Option<&str>, done: bool, size: u64, mtime_ms: u64, exec: bool, quarantine: bool, expect: &Value) -> Result<Value> {
        let names = parts(path)?;
        if upload_id.len() < 8 || upload_id.len() > 64 || !upload_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return Err(invalid("上传参数无效"));
        }
        let part = self.parts.join(format!("{upload_id}.part"));
        // A failed chunk drops what came before: the transfer starts over.
        let result = (|| {
            let root = self.root(id)?;
            let data = base64::engine::general_purpose::STANDARD.decode(data_base64).map_err(|_| invalid("文件数据无效"))?;
            let data = match encoding {
                None => data,
                Some("deflate-raw") => inflate(&data)?,
                Some(_) => return Err(invalid("不支持这种编码")),
            };
            if data.len() > MAX_CHUNK_BYTES || offset + data.len() as u64 > MAX_FILE_BYTES {
                return Err(SyncError::new("too_large", "文件太大，不同步"));
            }
            fs::create_dir_all(&self.parts).map_err(SyncError::io)?;
            if offset == 0 {
                sweep(&self.parts);
            } else if fs::metadata(&part).map(|m| m.len()).ok() != Some(offset) {
                return Err(SyncError::new("upload_failed", "传输中断了，请重试"));
            }
            let mut file = fs::OpenOptions::new().create(true).write(true).append(offset > 0).truncate(offset == 0).open(&part).map_err(SyncError::io)?;
            file.write_all(&data).map_err(SyncError::io)?;
            drop(file);
            let received = offset + data.len() as u64;
            if !done {
                return Ok(json!({ "received": received }));
            }
            if received != size {
                return Err(SyncError::new("upload_failed", "文件大小不对，请重试"));
            }
            let state = self.place(&root, &names, &part, expectation(expect)?, mtime_ms, exec, quarantine, upload_id)?;
            Ok(json!({ "size": state.size, "mtime_ms": state.mtime_ms }))
        })();
        if done || result.is_err() {
            let _ = fs::remove_file(&part);
        }
        result
    }

    /// Written to a new hidden file beside the target, checked once more, then renamed over it, or
    /// linked in where nothing may be (a file made meanwhile is never replaced). Returns what it put there.
    #[allow(clippy::too_many_arguments)]
    fn place(&self, root: &Path, names: &[String], part: &Path, expect: Option<State>, mtime_ms: u64, exec: bool, quarantine: bool, upload_id: &str) -> Result<State> {
        self.folders(root, &names[..names.len() - 1])?;
        let target = root.join(names.join("/"));
        #[cfg_attr(not(unix), allow(unused_mut))]
        let mut mode = if exec { 0o755 } else { 0o644 };
        match open_nofollow(&target) {
            Ok(existing) => {
                let meta = existing.metadata().map_err(SyncError::io)?;
                if !meta.is_file() || expect != Some(state_of(&meta)) {
                    return Err(SyncError::conflict());
                }
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let had = meta.permissions().mode() & 0o777;
                    mode = if exec { had | 0o100 } else { had & 0o666 };
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if expect.is_some() {
                    return Err(SyncError::new("sync_conflict", "文件在这期间删掉了"));
                }
            }
            Err(e) => return Err(SyncError::io(e)),
        }
        let temp = target.with_file_name(format!("{TEMP_PREFIX}{upload_id}.tmp"));
        let result = (|| {
            #[cfg(unix)]
            let mut out = {
                use std::os::unix::fs::OpenOptionsExt;
                fs::OpenOptions::new().write(true).create_new(true).mode(0o600).custom_flags(NOFOLLOW).open(&temp).map_err(SyncError::io)?
            };
            #[cfg(not(unix))]
            let mut out = fs::OpenOptions::new().write(true).create_new(true).open(&temp).map_err(SyncError::io)?;
            let mut source = fs::File::open(part).map_err(SyncError::io)?;
            std::io::copy(&mut source, &mut out).map_err(SyncError::io)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                out.set_permissions(fs::Permissions::from_mode(mode)).map_err(SyncError::io)?;
            }
            out.set_modified(UNIX_EPOCH + Duration::from_millis(mtime_ms)).map_err(SyncError::io)?;
            let placed = state_of(&out.metadata().map_err(SyncError::io)?);
            drop(out);
            if quarantine {
                crate::shared_file::quarantine(&temp);
            }
            // Checked again just before: an edit saved during the copy is not replaced.
            let now = match open_nofollow(&target) {
                Ok(file) => Some(state_of(&file.metadata().map_err(SyncError::io)?)),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                Err(e) => return Err(SyncError::io(e)),
            };
            if now != expect {
                return Err(SyncError::conflict());
            }
            if expect.is_some() {
                fs::rename(&temp, &target).map_err(SyncError::io)?;
            } else {
                match fs::hard_link(&temp, &target) {
                    Ok(()) => {
                        let _ = fs::remove_file(&temp);
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => return Err(SyncError::conflict()),
                    // Disks without hard links (exFAT, many network shares): checked once more, then renamed.
                    Err(_) => {
                        if fs::symlink_metadata(&target).is_ok() {
                            return Err(SyncError::conflict());
                        }
                        fs::rename(&temp, &target).map_err(SyncError::io)?;
                    }
                }
            }
            Ok(placed)
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temp);
        }
        let _ = mode;
        result
    }

    /// Renames a file to a new name in the same root (a conflicted copy), never over another file.
    pub fn rename(&self, id: &str, from: &str, to: &str, expect: &Value) -> Result<Value> {
        let root = self.root(id)?;
        let (_, state) = self.open_file(&root, from, expectation(expect)?)?;
        let to_names = parts(to)?;
        self.folders(&root, &to_names[..to_names.len() - 1])?;
        let target = root.join(to_names.join("/"));
        if fs::symlink_metadata(&target).is_ok() {
            return Err(SyncError::new("sync_conflict", "新名字已经有文件了"));
        }
        fs::rename(root.join(parts(from)?.join("/")), &target).map_err(SyncError::io)?;
        Ok(json!({ "size": state.size, "mtime_ms": state.mtime_ms }))
    }

    /// Moves a file to the Trash if it is still `expect`; removes a folder only when empty.
    pub fn remove(&self, id: &str, path: &str, expect: &Value, dir: bool) -> Result<Value> {
        let root = self.root(id)?;
        let names = parts(path)?;
        let full = root.join(names.join("/"));
        if dir {
            match fs::symlink_metadata(&full) {
                Err(_) => return Ok(json!({ "gone": true })),
                Ok(meta) if !meta.is_dir() => return Err(SyncError::new("sync_conflict", "这里现在不是文件夹")),
                Ok(_) => {}
            }
            self.folders(&root, &names)?;
            let _ = fs::remove_file(full.join(".DS_Store"));
            return match fs::remove_dir(&full) {
                Ok(()) => Ok(json!({ "removed": true })),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({ "gone": true })),
                Err(_) => Ok(json!({ "kept": true })),
            };
        }
        match self.open_file(&root, path, expectation(expect)?) {
            Err(e) if e.code == "not_found" => return Ok(json!({ "gone": true })),
            Err(e) => return Err(e),
            Ok(_) => {}
        }
        if expectation(expect)?.is_none() {
            return Err(invalid("缺少文件状态"));
        }
        trash(&full)?;
        Ok(json!({ "removed": true, "trash": "trash" }))
    }

    pub fn load(&self, key: &str) -> Result<Value> {
        if !valid_key(key) {
            return Err(invalid("无效的名称"));
        }
        match fs::read_to_string(self.dir.join(format!("{key}.json"))) {
            Ok(text) => Ok(Value::String(text)),
            Err(_) => Ok(Value::Null),
        }
    }

    pub fn save(&self, key: &str, text: &str) -> Result<Value> {
        if !valid_key(key) || text.len() > MAX_STORED_BYTES || serde_json::from_str::<Value>(text).is_err() {
            return Err(invalid("无效的同步状态"));
        }
        fs::create_dir_all(&self.dir).map_err(SyncError::io)?;
        let temp = self.dir.join(format!("{key}.json.{}", random_id()));
        fs::write(&temp, text).map_err(SyncError::io)?;
        fs::rename(&temp, self.dir.join(format!("{key}.json"))).map_err(SyncError::io)?;
        Ok(json!({ "ok": true }))
    }

    pub fn discard(&self, key: &str) -> Result<Value> {
        if !valid_key(key) {
            return Err(invalid("无效的名称"));
        }
        let _ = fs::remove_file(self.dir.join(format!("{key}.json")));
        Ok(json!({ "ok": true }))
    }
}

/// Kinds that are compressed already: sent as they are.
const PACKED: &[&str] = &["jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "avif", "mp4", "mov", "m4v", "mkv", "avi", "webm", "mp3", "m4a", "aac", "flac", "ogg", "opus",
    "zip", "gz", "tgz", "bz2", "xz", "7z", "rar", "zst", "docx", "xlsx", "pptx", "key", "pages", "numbers", "pdf", "woff", "woff2", "dmg", "apk", "ipa", "jar"];

fn compressible(path: &str, data: &[u8]) -> bool {
    let extension = Path::new(path).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    data.len() >= 256 && !PACKED.contains(&extension.as_str())
}

fn deflate(data: &[u8]) -> Option<Vec<u8>> {
    let mut encoder = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::new(6));
    encoder.write_all(data).ok()?;
    encoder.finish().ok()
}

/// Never more than one chunk once inflated.
fn inflate(data: &[u8]) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    flate2::read::DeflateDecoder::new(data).take(MAX_CHUNK_BYTES as u64 + 1).read_to_end(&mut out).map_err(|_| invalid("文件数据无效"))?;
    if out.len() > MAX_CHUNK_BYTES {
        return Err(invalid("文件数据无效"));
    }
    Ok(out)
}

fn sweep(parts: &Path) {
    let Ok(entries) = fs::read_dir(parts) else { return };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let old = entry.metadata().and_then(|m| m.modified()).ok().and_then(|t| now.duration_since(t).ok()).is_some_and(|age| age > Duration::from_secs(24 * 3600));
        if old {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// The Trash, as Finder's 移到废纸篓 (「放回原处」 works).
#[cfg(target_os = "macos")]
pub fn trash(path: &Path) -> Result<()> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|error| SyncError::new("trash_unavailable", format!("没法移到废纸篓：{}", error.localizedDescription())))
}

#[cfg(not(target_os = "macos"))]
pub fn trash(_path: &Path) -> Result<()> {
    Err(SyncError::new("unsupported", "这台电脑暂不支持同步"))
}

/// This Mac's name as Sharing settings show it, for conflicted copies.
pub fn host_name() -> String {
    #[cfg(target_os = "macos")]
    if let Ok(output) = std::process::Command::new("/usr/sbin/scutil").args(["--get", "ComputerName"]).output() {
        let name = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if !name.is_empty() {
            return name;
        }
    }
    std::env::var("HOSTNAME").unwrap_or_else(|_| "这台电脑".into())
}

fn text<'a>(args: &'a Value, key: &str) -> Result<&'a str> {
    args.get(key).and_then(Value::as_str).ok_or_else(|| invalid("缺少参数"))
}

fn number(args: &Value, key: &str) -> Result<u64> {
    args.get(key).and_then(Value::as_u64).ok_or_else(|| invalid("缺少参数"))
}

/// One operation the page asks for (`folderSync(op, args)` in bridge.js); the folder panel is handled in main.rs.
pub fn dispatch(sync: &FolderSync, op: &str, args: &Value) -> Result<Value> {
    let null = Value::Null;
    let expect = args.get("expect").unwrap_or(&null);
    match op {
        "roots" => Ok(sync.list_roots()),
        "create" => sync.create(text(args, "name")?),
        "forget" => sync.forget(text(args, "id")?).map(|_| json!({ "ok": true })),
        "scan" => {
            let exclude: Vec<String> = args.get("exclude").and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default();
            if exclude.len() > 100 {
                return Err(invalid("排除规则太多"));
            }
            sync.scan(text(args, "id")?, &exclude)
        }
        "read" => sync.read(
            text(args, "id")?,
            text(args, "path")?,
            number(args, "offset")?,
            number(args, "length")? as usize,
            expect,
            args.get("accept").and_then(Value::as_array).is_some_and(|a| a.iter().any(|e| e == "deflate-raw")),
        ),
        "hash" => sync.hash(text(args, "id")?, text(args, "path")?, expect),
        "write" => sync.write(
            text(args, "id")?,
            text(args, "path")?,
            text(args, "upload_id")?,
            number(args, "offset")?,
            text(args, "data_base64")?,
            args.get("encoding").and_then(Value::as_str),
            args.get("done").and_then(Value::as_bool).unwrap_or(false),
            args.get("size").and_then(Value::as_u64).unwrap_or(0),
            args.get("mtime_ms").and_then(Value::as_u64).unwrap_or(0),
            args.get("exec").and_then(Value::as_bool).unwrap_or(false),
            args.get("quarantine").and_then(Value::as_bool).unwrap_or(false),
            expect,
        ),
        "remove" => sync.remove(text(args, "id")?, text(args, "path")?, expect, args.get("dir").and_then(Value::as_bool).unwrap_or(false)),
        "mkdir" => sync.mkdir(text(args, "id")?, text(args, "path")?),
        "rename" => sync.rename(text(args, "id")?, text(args, "from")?, text(args, "to")?, expect),
        "load" => sync.load(text(args, "key")?),
        "save" => sync.save(text(args, "key")?, text(args, "text")?),
        "discard" => sync.discard(text(args, "key")?),
        "host" => Ok(json!({ "name": host_name() })),
        _ => Err(invalid("不支持这个同步操作")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (tempfile::TempDir, FolderSync, String, PathBuf) {
        let temp = tempfile::tempdir().unwrap();
        let home = fs::canonicalize(temp.path()).unwrap();
        let sync = FolderSync::new(home.join("state"), home.join("parts"), home.clone());
        let root = home.join("project");
        fs::create_dir(&root).unwrap();
        let id = sync.register(&root).unwrap()["id"].as_str().unwrap().to_string();
        (temp, sync, id, root)
    }

    fn put(sync: &FolderSync, id: &str, path: &str, text: &str, expect: Value) -> Result<Value> {
        let data = base64::engine::general_purpose::STANDARD.encode(text);
        sync.write(id, path, "upload-0001", 0, &data, None, true, text.len() as u64, 1_700_000_000_000, false, false, &expect)
    }

    #[test]
    fn names_match_like_the_gateway() {
        assert!(glob("node_modules", "node_modules"));
        assert!(glob("*.tmp", "a.tmp") && glob("~$*", "~$x.docx") && glob("a?c", "abc"));
        assert!(!glob("*.tmp", "a.tmpx") && !glob("a?c", "ac"));
    }

    #[test]
    fn only_chosen_folders_under_home_can_sync() {
        let (_temp, sync, _, root) = setup();
        assert_eq!(sync.allowed(&sync.home).unwrap_err().code, "forbidden");
        assert_eq!(sync.allowed(Path::new("/")).unwrap_err().code, "forbidden");
        fs::create_dir(sync.home.join("Library")).unwrap();
        assert_eq!(sync.allowed(&sync.home.join("Library")).unwrap_err().code, "forbidden");
        // The same folder keeps its id; an unknown id reaches nothing.
        let again = sync.register(&root).unwrap();
        assert_eq!(sync.list_roots().as_array().unwrap().len(), 1);
        assert_eq!(sync.root(again["id"].as_str().unwrap()).unwrap(), root);
        assert_eq!(sync.root("nope").unwrap_err().code, "not_found");
        assert!(parts("../x").is_err() && parts("/etc/passwd").is_err() && parts("a//b").is_err());
    }

    #[test]
    fn a_new_default_folder_never_takes_one_with_files() {
        let (_temp, sync, _, _) = setup();
        let first = sync.create("MacBook Pro · 论文").unwrap();
        let path = PathBuf::from(first["path"].as_str().unwrap());
        assert!(path.ends_with("Panecast 同步/MacBook Pro · 论文"));
        fs::write(path.join("a.txt"), "a").unwrap();
        let second = sync.create("MacBook Pro · 论文").unwrap();
        assert!(second["path"].as_str().unwrap().ends_with("论文 2"));
    }

    #[test]
    fn scan_leaves_out_links_and_excluded_names() {
        let (_temp, sync, id, root) = setup();
        fs::create_dir_all(root.join("docs/node_modules")).unwrap();
        fs::write(root.join("docs/a.md"), "hello").unwrap();
        fs::write(root.join("docs/node_modules/x.js"), "x").unwrap();
        fs::write(root.join(".panecast-sync-x.tmp"), "half").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&sync.home, root.join("home")).unwrap();
        let scan = sync.scan(&id, &["node_modules".into()]).unwrap();
        let mut paths: Vec<String> = scan["entries"].as_array().unwrap().iter().map(|e| e["path"].as_str().unwrap().to_string()).collect();
        paths.sort();
        assert_eq!(paths, vec!["docs", "docs/a.md", "home"]);
        // The link is listed as one, never followed.
        assert!(scan["entries"].as_array().unwrap().iter().any(|e| e["path"] == "home" && e["link"] == true));
    }

    #[test]
    fn writes_need_what_they_replace() {
        let (_temp, sync, id, root) = setup();
        let placed = put(&sync, &id, "notes/today.md", "first", Value::Null).unwrap();
        assert_eq!(placed, json!({ "size": 5, "mtime_ms": 1_700_000_000_000u64 }));
        assert_eq!(fs::read_to_string(root.join("notes/today.md")).unwrap(), "first");
        assert_eq!(put(&sync, &id, "notes/today.md", "x", Value::Null).unwrap_err().code, "sync_conflict");
        assert_eq!(put(&sync, &id, "notes/today.md", "x", json!({ "size": 5, "mtime_ms": 1 })).unwrap_err().code, "sync_conflict");
        put(&sync, &id, "notes/today.md", "second", placed).unwrap();
        assert_eq!(fs::read_to_string(root.join("notes/today.md")).unwrap(), "second");
        // Nothing half-written or left over.
        assert_eq!(fs::read_dir(root.join("notes")).unwrap().count(), 1);
        assert_eq!(fs::read_dir(&sync.parts).unwrap().count(), 0);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn nothing_is_written_or_read_through_a_link() {
        let (_temp, sync, id, root) = setup();
        let outside = sync.home.join("outside");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("key"), "secret").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("escape")).unwrap();
        assert_eq!(put(&sync, &id, "escape/new", "x", Value::Null).unwrap_err().code, "forbidden");
        assert_eq!(sync.read(&id, "escape/key", 0, 10, &Value::Null, false).unwrap_err().code, "forbidden");
        assert!(!outside.join("new").exists());
    }

    #[test]
    fn reads_check_the_file_is_still_the_one_listed() {
        let (_temp, sync, id, root) = setup();
        fs::write(root.join("data.txt"), "abcdefghij").unwrap();
        let state = state_of(&fs::metadata(root.join("data.txt")).unwrap());
        let expect = json!({ "size": state.size, "mtime_ms": state.mtime_ms });
        let first = sync.read(&id, "data.txt", 0, 4, &expect, false).unwrap();
        assert_eq!(first["data_base64"], json!(base64::engine::general_purpose::STANDARD.encode("abcd")));
        assert_eq!(first["done"], json!(false));
        assert_eq!(sync.read(&id, "data.txt", 8, 4, &expect, false).unwrap()["done"], json!(true));
        assert_eq!(sync.read(&id, "data.txt", 0, 4, &json!({ "size": 10, "mtime_ms": 3 }), false).unwrap_err().code, "sync_conflict");
        assert_eq!(sync.hash(&id, "data.txt", &expect).unwrap()["sha256"], json!("72399361da6a7754fec986dca5b7cbaf1c810a28ded4abaf56b2106d06cb78b0"));
    }

    #[test]
    fn conflicted_copies_never_replace_a_file() {
        let (_temp, sync, id, root) = setup();
        fs::write(root.join("a.md"), "mine").unwrap();
        fs::write(root.join("b.md"), "other").unwrap();
        let state = state_of(&fs::metadata(root.join("a.md")).unwrap());
        let expect = json!({ "size": state.size, "mtime_ms": state.mtime_ms });
        assert_eq!(sync.rename(&id, "a.md", "b.md", &expect).unwrap_err().code, "sync_conflict");
        sync.rename(&id, "a.md", "a (copy).md", &expect).unwrap();
        assert_eq!(fs::read_to_string(root.join("a (copy).md")).unwrap(), "mine");
    }

    #[test]
    fn empty_folders_go_and_full_ones_stay() {
        let (_temp, sync, id, root) = setup();
        fs::create_dir_all(root.join("empty")).unwrap();
        fs::write(root.join("empty/.DS_Store"), "").unwrap();
        fs::create_dir_all(root.join("full")).unwrap();
        fs::write(root.join("full/a"), "a").unwrap();
        assert_eq!(sync.remove(&id, "empty", &Value::Null, true).unwrap(), json!({ "removed": true }));
        assert_eq!(sync.remove(&id, "full", &Value::Null, true).unwrap(), json!({ "kept": true }));
        assert_eq!(sync.remove(&id, "missing.txt", &json!({ "size": 1, "mtime_ms": 1 }), false).unwrap(), json!({ "gone": true }));
    }

    #[test]
    fn text_goes_compressed_when_the_other_side_takes_it() {
        let (_temp, sync, id, root) = setup();
        let text = "hello sync ".repeat(2000);
        fs::write(root.join("notes.md"), &text).unwrap();
        fs::write(root.join("photo.jpg"), &text).unwrap();
        let state = state_of(&fs::metadata(root.join("notes.md")).unwrap());
        let expect = json!({ "size": state.size, "mtime_ms": state.mtime_ms });
        let packed = sync.read(&id, "notes.md", 0, 1 << 20, &expect, true).unwrap();
        assert_eq!(packed["encoding"], json!("deflate-raw"));
        let bytes = base64::engine::general_purpose::STANDARD.decode(packed["data_base64"].as_str().unwrap()).unwrap();
        assert!(bytes.len() * 10 < text.len());
        assert_eq!(inflate(&bytes).unwrap(), text.as_bytes());
        assert!(sync.read(&id, "notes.md", 0, 1 << 20, &expect, false).unwrap().get("encoding").is_none());
        let jpg = state_of(&fs::metadata(root.join("photo.jpg")).unwrap());
        assert!(sync.read(&id, "photo.jpg", 0, 1 << 20, &json!({ "size": jpg.size, "mtime_ms": jpg.mtime_ms }), true).unwrap().get("encoding").is_none());
        // Taken compressed; a chunk inflating past one chunk is refused.
        let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
        sync.write(&id, "copy.md", "deflate-0001", 0, &data, Some("deflate-raw"), true, text.len() as u64, 1_700_000_000_000, false, false, &Value::Null).unwrap();
        assert_eq!(fs::read_to_string(root.join("copy.md")).unwrap(), text);
        let bomb = base64::engine::general_purpose::STANDARD.encode(deflate(&vec![0u8; 5 * 1024 * 1024]).unwrap());
        assert_eq!(sync.write(&id, "bomb", "deflate-0002", 0, &bomb, Some("deflate-raw"), true, 5 * 1024 * 1024, 1, false, false, &Value::Null).unwrap_err().code, "invalid_params");
    }

    /// The arguments exactly as the page sends them (client/src/sync/sides.ts, LocalSide).
    #[test]
    fn the_page_operations_arrive_through_dispatch() {
        let (_temp, sync, id, root) = setup();
        let data = base64::engine::general_purpose::STANDARD.encode("你好");
        let written = dispatch(&sync, "write", &json!({ "id": id, "path": "文档/a.md", "upload_id": "abcdef0123", "offset": 0, "data_base64": data,
            "done": true, "size": 6, "mtime_ms": 1_700_000_000_000u64, "exec": false, "expect": null })).unwrap();
        assert_eq!(written, json!({ "size": 6, "mtime_ms": 1_700_000_000_000u64 }));
        let scan = dispatch(&sync, "scan", &json!({ "id": id, "exclude": [".DS_Store"] })).unwrap();
        assert_eq!(scan["entries"].as_array().unwrap().len(), 2);
        let expect = json!({ "size": 6, "mtime_ms": 1_700_000_000_000u64 });
        let read = dispatch(&sync, "read", &json!({ "id": id, "path": "文档/a.md", "offset": 0, "length": 1_048_576, "expect": expect })).unwrap();
        assert_eq!(read["data_base64"], json!(data));
        assert!(dispatch(&sync, "hash", &json!({ "id": id, "path": "文档/a.md", "expect": expect })).unwrap()["sha256"].is_string());
        dispatch(&sync, "rename", &json!({ "id": id, "from": "文档/a.md", "to": "文档/a（冲突副本）.md", "expect": expect })).unwrap();
        assert!(root.join("文档/a（冲突副本）.md").is_file());
        dispatch(&sync, "mkdir", &json!({ "id": id, "path": "空" })).unwrap();
        assert_eq!(dispatch(&sync, "remove", &json!({ "id": id, "path": "空", "dir": true, "expect": null })).unwrap(), json!({ "removed": true }));
        assert_eq!(dispatch(&sync, "read", &json!({ "id": "other", "path": "x", "offset": 0, "length": 1, "expect": null })).unwrap_err().code, "not_found");
        assert_eq!(dispatch(&sync, "nope", &json!({})).unwrap_err().code, "invalid_params");
    }

    #[test]
    fn state_is_kept_under_known_names_only() {
        let (_temp, sync, _, _) = setup();
        sync.save("pairs", "{\"pairs\":[]}").unwrap();
        assert_eq!(sync.load("pairs").unwrap(), json!("{\"pairs\":[]}"));
        assert!(sync.save("../roots", "{}").is_err());
        assert!(sync.save("roots", "{}").is_err());
        assert!(sync.save("state-a1", "not json").is_err());
        assert_eq!(sync.load("state-none").unwrap(), Value::Null);
    }
}
