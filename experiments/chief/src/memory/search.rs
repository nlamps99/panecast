//! FTS5/BM25 on the original messages. Adjacent character pairs make
//! Chinese text searchable even without spaces or a system tokenizer.
use super::*;
use std::collections::HashSet;

fn cjk(c: char) -> bool {
    matches!(c as u32,0x3400..=0x9fff|0xf900..=0xfaff|0x20000..=0x323af)
}

pub(super) fn terms(text: &str) -> Vec<String> {
    let mut result = Vec::new();
    let mut word = String::new();
    let mut prev = None;
    for c in text.chars().chain([' ']) {
        if c.is_ascii_alphanumeric() {
            if word.len() < 64 {
                word.push(c.to_ascii_lowercase());
            }
        } else if !word.is_empty() {
            result.push(std::mem::take(&mut word));
        }
        if cjk(c) {
            if let Some(a) = prev {
                result.push(format!("{a}{c}"))
            }
            prev = Some(c)
        } else {
            prev = None
        }
    }
    result
}

fn stamp(time: i64) -> String {
    chrono::DateTime::from_timestamp(time, 0)
        .map(|d| d.with_timezone(&Local).format("%Y-%m-%d %H:%M").to_string())
        .unwrap_or_default()
}

fn snippet(text: &str, query: &str, words: &[String]) -> String {
    let offset = text
        .find(query)
        .or_else(|| words.iter().find_map(|w| text.find(w)))
        .unwrap_or(0);
    let start = text[..offset]
        .char_indices()
        .rev()
        .nth(80)
        .map_or(0, |(i, _)| i);
    format!(
        "{}{}",
        if start > 0 { "…" } else { "" },
        clipped(&text[start..], 450)
    )
}

impl Book {
    pub(super) fn matches(
        &self,
        scope: Option<(&str, u64)>,
        query: &str,
        limit: usize,
    ) -> Result<Vec<String>> {
        let query = query.trim();
        if query.is_empty() || scope.is_some_and(|(_, end)| end == 0) {
            return Ok(vec![]);
        }
        let mut seen = HashSet::new();
        let words: Vec<_> = terms(query)
            .into_iter()
            .filter(|w| {
                w.len() > 1
                    && seen.insert(w.clone())
                    && !matches!(
                        w.as_str(),
                        "什么"
                            | "记得"
                            | "之前"
                            | "我们"
                            | "那个"
                            | "请问"
                            | "the"
                            | "and"
                            | "was"
                            | "that"
                    )
            })
            .take(32)
            .collect();
        let (stream, end) = scope.unzip();
        let mut matches = Vec::new();
        if !words.is_empty() {
            let pattern = words
                .iter()
                .map(|w| format!("\"{w}\""))
                .collect::<Vec<_>>()
                .join(" OR ");
            let mut stmt = self.conn.prepare(
                "SELECT m.id,m.kind,m.body,m.ts FROM search JOIN messages m ON m.id=search.rowid
                WHERE search MATCH ?1 AND (?2 IS NULL OR (m.stream=?2 AND m.pos<?3))
                ORDER BY bm25(search), m.id DESC LIMIT ?4",
            )?;
            let mut rows = stmt.query(params![pattern, stream, end, limit])?;
            while let Some(r) = rows.next()? {
                let id: i64 = r.get(0)?;
                let body: String = r.get(2)?;
                matches.push(format!(
                    "h{id} · {} · {} · {}",
                    stamp(r.get(3)?),
                    r.get::<_, String>(1)?,
                    snippet(&body, query, &words)
                ));
            }
        }
        if scope.is_none() {
            // Manual searches also accept one character, punctuation and
            // arbitrary Unicode. Prefer literal hits above token matches.
            let mut stmt=self.conn.prepare("SELECT id,kind,body,ts FROM messages WHERE instr(lower(body),lower(?1))>0 ORDER BY id DESC LIMIT ?2")?;
            let mut rows = stmt.query(params![query, limit])?;
            let mut exact = Vec::new();
            while let Some(r) = rows.next()? {
                let id: i64 = r.get(0)?;
                matches.retain(|line| !line.starts_with(&format!("h{id} ")));
                exact.push(format!(
                    "h{id} · {} · {} · {}",
                    stamp(r.get(3)?),
                    r.get::<_, String>(1)?,
                    snippet(&r.get::<_, String>(2)?, query, &words)
                ));
            }
            exact.extend(matches);
            exact.truncate(limit);
            return Ok(exact);
        }
        Ok(matches)
    }

    pub(super) fn recall(&self, query: &str) -> Result<String> {
        ensure!(
            !query.is_empty() && query.chars().count() <= 150,
            "用法示例  回忆 代码审查"
        );
        let mut found = self.find_notes(query)?;
        found.extend(self.matches(None, query, 8)?);
        if found.is_empty() {
            return Ok("没有找到匹配的记忆。可以换个关键词。".to_string());
        }
        Ok(format!(
            "{}\n\n输入「原文 h编号」或「查看记忆 m编号」查看详情。",
            found.join("\n")
        ))
    }

    pub(super) fn original(&self, key: &str, date_only: bool) -> Result<String> {
        let (reference, page) = key.split_once(' ').unwrap_or((key, "1"));
        let id: i64 = reference
            .trim_start_matches('h')
            .parse()
            .context("用法示例  原文 h1")?;
        let (body, time): (String, i64) = self
            .conn
            .query_row("SELECT body,ts FROM messages WHERE id=?1", [id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()?
            .context("找不到这条记录。")?;
        let head = format!("h{id} · {}", stamp(time));
        if date_only {
            return Ok(head);
        }
        let page: usize = page.trim().parse()?;
        let pages = body.chars().count().div_ceil(4000).max(1);
        ensure!((1..=pages).contains(&page), "只有 {pages} 页");
        let part: String = body.chars().skip((page - 1) * 4000).take(4000).collect();
        let next = if page < pages {
            format!("\n继续查看  原文 h{id} {}", page + 1)
        } else {
            String::new()
        };
        Ok(format!("{head} · {page}/{pages}\n{part}{next}"))
    }
}
