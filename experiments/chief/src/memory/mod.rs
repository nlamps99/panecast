//! One local OptChat store per verified workspace + project. The conversation
//! owner keeps its transcript separately. Only successful, consented AI turns
//! enter the tree. Models share one stream within that boundary.
mod check_in;
mod commands;
mod dream;
mod files;
mod notes;
mod remember;
mod review;
mod search;
#[cfg(test)]
mod tests;
mod tree;
mod wake;

use crate::{digest, private_dir, workspace::Scope};
use anyhow::{Context, Result, bail, ensure};
pub use check_in::report_is_final as final_report;
use chrono::Local;
pub use commands::{Action, parse};

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

pub struct Turn<'a> {
    pub stream: &'a str,
    pub request: &'a str,
    pub question: &'a str,
    pub reply: &'a str,
    pub summary: &'a str,
    pub merges: &'a Value,
    pub ops: &'a [Value],
    pub follow_up: &'a Value,
}
pub struct Book {
    conn: Connection,
}

pub fn location(home: &Path, scope: &Scope) -> Result<PathBuf> {
    // The socket path is transient. A different project in the same workspace
    // must never receive that workspace's previous project's notes.
    let key = digest(serde_json::to_vec(&(scope.key(), &scope.cwd))?);
    Ok(home.join("optchat").join(&key[..24]).join("memory.sqlite3"))
}

fn now() -> i64 {
    Local::now().timestamp()
}

fn clipped(text: &str, chars: usize) -> String {
    match text.char_indices().nth(chars) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_owned(),
    }
}

fn secret(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    let compact = lower.split_whitespace().collect::<String>();
    [
        "-----beginprivatekey",
        "-----beginopensshprivatekey",
        "-----beginrsaprivatekey",
        "authorization:bearer",
        "api_key=",
        "apikey=",
        "api-key:",
        "password=",
        "密码是",
        "密钥是",
        "access_token=",
        "auth_token=",
        "github_pat_",
        "ghp_",
        "sk-ant-",
        "sk-proj-",
        "xoxb-",
    ]
    .iter()
    .any(|p| compact.contains(p))
        || lower
            .split(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '-' | '_'))
            .any(|v| v.len() >= 16 && (v.starts_with("sk-") || v.starts_with("akia")))
}

pub fn retained(text: &str) -> &str {
    if secret(text) {
        "（此条含疑似凭据，未纳入记忆）"
    } else {
        text
    }
}

impl Book {
    pub fn open(home: &Path, scope: &Scope) -> Result<Self> {
        // Darwin aliases /var and /tmp. Resolve the trusted home before
        // applying SQLite NOFOLLOW to the private directories below it.
        let path = location(&home.canonicalize()?, scope)?;
        private_dir(&home.join("optchat"))?;
        private_dir(path.parent().context("缺少记忆目录")?)?;
        use std::os::unix::fs::OpenOptionsExt;
        let file = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&path)?;
        ensure!(file.metadata()?.is_file(), "车头记忆库路径无效。");
        let conn = Connection::open_with_flags(
            path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        conn.busy_timeout(Duration::from_secs(3))?;
        conn.execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA synchronous=FULL;",
        )?;
        match conn.pragma_query_value(None, "user_version", |r| r.get::<_, i32>(0))? {
            0 => {
                conn.execute_batch(include_str!("schema.sql"))?;
                conn.execute_batch(include_str!("upgrade.sql"))?;
            }
            1 => conn.execute_batch(include_str!("upgrade.sql"))?,
            2 => (),
            _ => bail!("记忆库来自较新的车头，请升级后再打开。"),
        }
        Ok(Self { conn })
    }

    fn setting(&self, key: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT value FROM settings WHERE key=?1", [key], |r| {
                r.get(0)
            })
            .optional()?)
    }

    fn set(&self, key: &str, value: &str) -> Result<()> {
        self.conn.execute("INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",params![key,value])?;
        Ok(())
    }

    pub fn context(&self, stream: &str, question: &str, recent: usize) -> Result<Value> {
        let (past, end) = self.view(stream, recent)?;
        let matches = self.matches(Some((stream, end)), question, 4)?;
        let merge = self.merge_inputs(stream)?;
        let rows = notes::rows(&self.conn)?;
        Ok(
            json!({"history":past,"recall":matches,"merge":merge,"workspace":self.note_context(question)?,
             "profile":notes::profile(&rows),"files":files::block_text(&rows),
             "now": Local::now().to_rfc3339(), "followups":self.pending()?, "last_check_in": self.setting("last_post")?}),
        )
    }
}

impl Book {
    pub fn active(&self) -> Result<Option<String>> {
        self.setting("active")
    }
    pub fn detach(&self) -> Result<()> {
        self.conn.execute(
            "DELETE FROM settings WHERE key IN ('active','last_post')",
            [],
        )?;
        Ok(())
    }

    /// Read requests from the planner are restricted to virtual project files
    /// and the active conversation; they cannot access other streams or paths.
    pub fn lookup(&self, stream: &str, request: &Value) -> Result<Value> {
        let arg = request["arg"].as_str().context("缺少记忆查询参数")?;
        ensure!(arg.len() <= 512, "参数太长");
        let result = match request["tool"].as_str() {
            Some("memory_read") => {
                let rows = notes::rows(&self.conn)?;
                if arg == "index.md" {
                    files::index_text(&rows, 48_000)
                } else {
                    rows.into_iter()
                        .find(|r| r.path == arg)
                        .context("找不到笔记")?
                        .body
                }
            }
            Some("recall") => self
                .matches(Some((stream, i64::MAX as u64)), arg, 8)?
                .join("\n"),
            Some("zoom") => self.zoom(stream, arg)?,
            Some("original" | "date") => {
                let id: i64 = arg
                    .split_whitespace()
                    .next()
                    .unwrap_or("")
                    .trim_start_matches('h')
                    .parse()?;
                ensure!(
                    self.conn.query_row(
                        "SELECT EXISTS(SELECT 1 FROM messages WHERE id=?1 AND stream=?2)",
                        params![id, stream],
                        |r| r.get::<_, bool>(0)
                    )?,
                    "找不到原文"
                );
                self.original(arg, request["tool"] == "date")?
            }
            _ => bail!("未知记忆工具"),
        };
        Ok(json!({"request":request,"result":optchat_core::cut_at_bytes(&result,48_000)}))
    }
}
