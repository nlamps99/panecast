use super::*;
use std::collections::HashSet;

pub(super) const RULE: &str = "偏好";
pub(super) const FACT: &str = "笔记";
pub(super) const LOOP: &str = "待办";
const HISTORY: i64 = 30 * 86400;

struct Note {
    id: i64,
    kind: String,
    body: String,
    proposal: bool,
    closed: bool,
    source: Option<i64>,
    revision: i64,
}

impl Note {
    fn label(&self) -> String {
        let status = if self.proposal {
            "建议 · "
        } else if self.closed {
            "已完成 · "
        } else {
            ""
        };
        format!("m{} · {status}{}", self.id, self.kind)
    }
    fn line(&self) -> String {
        format!("{} · {}", self.label(), clipped(&self.body, 100))
    }
}

fn check(body: &str) -> Result<()> {
    ensure!(
        !body.is_empty() && body.chars().count() <= 1000 && !body.chars().any(char::is_control),
        "请写一行 1 到 1000 字的内容。"
    );
    ensure!(!secret(body), "这段文字可能含有凭据，请勿将它保存为记忆。");
    Ok(())
}

pub(super) fn add(conn: &Connection, kind: &str, text: &str, source: Option<i64>) -> Result<i64> {
    let body = text.trim();
    check(body)?;
    ensure!(matches!(kind, FACT | RULE | LOOP), "未知的记忆类型");
    let prior:Option<(i64,bool)>=conn.query_row("SELECT id,proposal FROM notes WHERE kind=?1 AND body=?2 COLLATE NOCASE AND closed=0 LIMIT 1",
        params![kind,body],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    if let Some((id, pending)) = prior {
        if source.is_none() && pending {
            conn.execute(
                "UPDATE notes SET proposal=0, updated=?1 WHERE id=?2",
                params![now(), id],
            )?;
        }
        return Ok(id);
    }
    conn.execute(
        "INSERT INTO notes(kind,body,source,proposal,updated) VALUES(?1,?2,?3,?4,?5)",
        params![kind, body, source, source.is_some(), now()],
    )?;
    Ok(conn.last_insert_rowid())
}

impl Book {
    fn notes(&self, only: Option<i64>) -> Result<Vec<Note>> {
        let mut q=self.conn.prepare("SELECT id,kind,body,proposal,closed,source,revision FROM notes WHERE (?1 IS NULL AND closed=0) OR id=?1 ORDER BY updated DESC,id DESC")?;
        let rows = q.query_map([only], |r| {
            Ok(Note {
                id: r.get(0)?,
                kind: r.get(1)?,
                body: r.get(2)?,
                proposal: r.get(3)?,
                closed: r.get(4)?,
                source: r.get(5)?,
                revision: r.get(6)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    fn note(&self, key: &str) -> Result<Note> {
        let id = key
            .trim_start_matches('m')
            .parse()
            .context("请输入记忆编号，例如 m1。")?;
        self.notes(Some(id))?.pop().context("本项目没有这条记忆。")
    }

    pub fn reference(&self, key: &str) -> Result<String> {
        let n = self.note(key)?;
        ensure!(!n.proposal && !n.closed, "只能引用已采纳、未关闭的记忆。");
        Ok(format!("m{} · {}", n.id, n.body))
    }

    pub(super) fn find_notes(&self, query: &str) -> Result<Vec<String>> {
        let lower = query.to_lowercase();
        Ok(self
            .notes(None)?
            .into_iter()
            .filter(|n| n.body.to_lowercase().contains(&lower))
            .take(8)
            .map(|n| n.line())
            .collect())
    }

    pub(super) fn list(&self, filter: &str) -> Result<String> {
        let notes = self.notes(None)?;
        let rows = notes
            .iter()
            .filter(|n| match filter {
                "待办" => !n.proposal && n.kind == LOOP,
                "建议" => n.proposal,
                _ => true,
            })
            .collect::<Vec<_>>();
        if rows.is_empty() {
            return Ok(match filter {
                "待办" => "当前没有未完成的待办。",
                "建议" => "暂无待采纳的建议。",
                _ => "还没有长期笔记。发送「记住 项目代号是水星」试试。",
            }
            .into());
        }
        let lines = rows
            .iter()
            .take(20)
            .map(|n| n.line())
            .collect::<Vec<_>>()
            .join("\n");
        Ok(format!(
            "{} 条{filter}\n{lines}\n\n查看记忆 m编号 · 修改记忆 m编号 新内容 · 忘记 m编号\n采纳 m编号 · 完成待办 m编号 · 回忆 关键词",
            rows.len()
        ))
    }

    pub(super) fn write(&self, kind: &str, text: &str) -> Result<String> {
        let id = add(&self.conn, kind, text, None)?;
        Ok(format!(
            "已记住 · m{id} · {kind}\n{text}\n仅用于本工作区的当前项目。可用「忘记 m{id}」移除。"
        ))
    }

    pub(super) fn edit(&mut self, verb: &str, args: &str) -> Result<String> {
        let (key, text) = args.split_once(char::is_whitespace).unwrap_or((args, ""));
        let n = self.note(key)?;
        let id = n.id;
        ensure!(
            verb == "修改记忆" || text.trim().is_empty(),
            "请只输入一个记忆编号。"
        );
        let tx = self.conn.transaction()?;
        let at = now();
        tx.execute("DELETE FROM revisions WHERE replaced<?1", [at - HISTORY])?;
        let answer = match verb {
            "查看记忆" => {
                let source = n
                    .source
                    .map(|s| format!(" · 原文 h{s}"))
                    .unwrap_or_default();
                format!("{} · 第 {} 版{source}\n{}", n.label(), n.revision, n.body)
            }
            "记忆历史" => {
                let mut q=tx.prepare("SELECT version,body FROM revisions WHERE note=?1 ORDER BY version DESC LIMIT 10")?;
                let rows = q
                    .query_map([id], |r| {
                        Ok(format!(
                            "第 {} 版 · {}",
                            r.get::<_, i64>(0)?,
                            r.get::<_, String>(1)?
                        ))
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                format!(
                    "m{id} · 当前第 {} 版 · {}\n{}",
                    n.revision,
                    n.body,
                    rows.join("\n")
                )
            }
            "修改记忆" => {
                let body = text.trim();
                check(body)?;
                tx.execute(
                    "INSERT INTO revisions VALUES(?1,?2,?3,?4)",
                    params![id, n.revision, n.body, at],
                )?;
                tx.execute("UPDATE notes SET body=?1,revision=revision+1,updated=?2,source=NULL,proposal=0 WHERE id=?3",params![body,at,id])?;
                format!("已更新 m{id} · {body}")
            }
            "采纳" => {
                ensure!(n.proposal, "这条记忆无需采纳。");
                tx.execute(
                    "UPDATE notes SET proposal=0,updated=?1 WHERE id=?2",
                    params![at, id],
                )?;
                format!("已采纳 m{id} · {}", n.body)
            }
            "完成待办" => {
                ensure!(
                    n.kind == LOOP && !n.closed && !n.proposal,
                    "这条记忆不是进行中的待办。"
                );
                tx.execute(
                    "UPDATE notes SET closed=1,updated=?1 WHERE id=?2",
                    params![at, id],
                )?;
                format!("已完成待办 m{id}。")
            }
            "忘记" => {
                tx.execute("DELETE FROM notes WHERE id=?1", [id])?;
                // The original transcript may still contain the forgotten fact.
                // Start the next AI conversation without that previous stream.
                format!("已移除 m{id} 和旧版本，并重置 AI 上下文。原始对话和已确认的任务单仍保留。")
            }
            _ => bail!("未知的记忆操作"),
        };
        tx.commit()?;
        Ok(answer)
    }

    pub(super) fn note_context(&self, question: &str) -> Result<Vec<String>> {
        let tokens: HashSet<_> = search::terms(question).into_iter().collect();
        let mut notes = self.notes(None)?;
        notes.retain(|n| !n.proposal);
        notes.sort_by_cached_key(|n| {
            let score = search::terms(&n.body)
                .iter()
                .filter(|s| tokens.contains(*s))
                .count();
            (n.kind != RULE, std::cmp::Reverse(score), n.kind != LOOP)
        });
        let mut remaining = 8_000;
        let mut result = vec![];
        for n in notes {
            let item = format!("{} · {}", n.label(), n.body);
            if item.len() > remaining {
                continue;
            }
            remaining -= item.len();
            result.push(item);
        }
        Ok(result)
    }
}
