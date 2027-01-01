//! Display metadata only. The terminal hook selects one conversation, never
//! the most recent chat or another session which happens to share its cwd.
use crate::{digest, memory::retained, workspace::clean};
use rusqlite::{Connection, OpenFlags};
use std::{env, path::Path, time::Duration};

fn local_folder(uri: &str) -> Option<std::path::PathBuf> {
    let path = uri.strip_prefix("file://")?;
    if !path.starts_with('/') {
        return None;
    }
    let mut raw = path.bytes();
    let mut out = Vec::new();
    while let Some(byte) = raw.next() {
        if byte == b'%' {
            let mut digit = || char::from(raw.next()?).to_digit(16);
            out.push((digit()? * 16 + digit()?) as u8);
        } else {
            out.push(byte);
        }
    }
    Path::new(&String::from_utf8(out).ok()?).canonicalize().ok()
}

fn lookup(db: &Path, id: &str, folder: &Path) -> Option<String> {
    if !db.is_file() || db.is_symlink() || !folder.is_absolute() {
        return None;
    }
    let conn = Connection::open_with_flags(
        db,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    conn.busy_timeout(Duration::from_millis(35)).ok()?;
    let (title, uris): (String, String) = conn
        .query_row(
            "SELECT substr(title,1,256),substr(workspace_uris,1,16384) FROM conversation_summaries
         WHERE conversation_id=?1 AND coalesce(nesting_depth,0)=0 LIMIT 1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok()?;
    let project = folder.canonicalize().ok()?;
    let dirs: Vec<String> = serde_json::from_str(&uris).ok()?;
    if !dirs
        .iter()
        .filter_map(|uri| local_folder(uri))
        .any(|p| p == project)
    {
        return None;
    }
    let line = title.split_whitespace().collect::<Vec<_>>().join(" ");
    let line = clean(&line, 64);
    let line = line.trim();
    if line.is_empty()
        || retained(line) != line
        || generic(line)
        || line.starts_with("[DR2-")
        || line.starts_with(": '车头任务")
    {
        return None;
    }
    Some(line.to_owned())
}

pub fn generic(name: &str) -> bool {
    let text = name.trim().to_ascii_lowercase();
    matches!(
        text.as_str(),
        "" | "agy" | "antigravity" | "antigravity cli"
    ) || text.starts_with("agy --")
}

pub fn title(id: &str, folder: &Path) -> String {
    if !(8..=128).contains(&id.len())
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    {
        return String::new();
    }
    let result = env::var_os("HOME").and_then(|home| {
        lookup(
            &Path::new(&home).join(".gemini/antigravity-cli/conversation_summaries.db"),
            id,
            folder,
        )
    });
    result.unwrap_or_else(|| format!("agy · {}", &digest(id)[..6]))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_bound_project_and_session_can_supply_a_title() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("two words");
        std::fs::create_dir(&folder).unwrap();
        let db = dir.path().join("summaries.db");
        let conn = Connection::open(&db).unwrap();
        conn.execute_batch("CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY, title TEXT, workspace_uris TEXT, nesting_depth INTEGER);").unwrap();
        let uris = serde_json::json!([format!(
            "file://{}",
            folder.display().to_string().replace(' ', "%20")
        )])
        .to_string();
        for (id, title, depth) in [
            ("one", "分析\n数据", 0),
            ("two", "另一个", 0),
            ("child", "子任务", 1),
            ("private", "api_key=hidden", 0),
            ("pending", "agy", 0),
        ] {
            conn.execute(
                "INSERT INTO conversation_summaries VALUES(?,?,?,?)",
                rusqlite::params![id, title, uris, depth],
            )
            .unwrap();
        }
        assert_eq!(lookup(&db, "one", &folder).as_deref(), Some("分析 数据"));
        assert!(lookup(&db, "one", dir.path()).is_none());
        for id in ["child", "absent", "private", "pending"] {
            assert!(lookup(&db, id, &folder).is_none());
        }
        conn.execute(
            "UPDATE conversation_summaries SET title='更新后' WHERE conversation_id='one'",
            [],
        )
        .unwrap();
        assert_eq!(lookup(&db, "one", &folder).as_deref(), Some("更新后"));
        assert!(generic("AGY --conversation abc"));
        assert!(!generic("真实标题"));
    }
}
