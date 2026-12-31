//! One local OptChat store per verified workspace + project. The conversation
//! owner keeps its transcript separately. Only successful, consented AI turns
//! enter the tree. Changing provider starts a new, unlinked stream.
mod commands;
mod notes;
mod review;
mod search;
#[cfg(test)]
mod tests;
mod tree;

use crate::{digest, private_dir, workspace::Scope};
use anyhow::{Context, Result, bail, ensure};
use chrono::Local;
pub use commands::{Action, parse};
pub use review::Review;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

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
            0 => conn.execute_batch(include_str!("schema.sql"))?,
            1 => (),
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
        Ok(
            json!({"history":past,"recall":matches,"merge":merge,"workspace":self.note_context(question)?}),
        )
    }
}
