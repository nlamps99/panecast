//! Adapter around the original optchat-core tree. The messages, summaries,
//! FTS rows and tree checkpoint of a successful turn commit together.
use super::*;
use optchat_core::{Checkpoint, Kind, Memory, NODE, NodeId, Store, Work};
use serde::{Deserialize, Serialize};
use std::cell::Cell;

// Additional to the last four turns, exact recall hits and workspace notes.
const BUDGET: usize = optchat_core::VIEW;

#[derive(Serialize, Deserialize)]
struct Snapshot {
    count: u64,
    low: Vec<u64>,
    view: Vec<(u32, u64)>,
    compact: Vec<(u32, u64)>,
    merging: bool,
    compact_merging: bool,
}
impl Snapshot {
    fn encode(c: Checkpoint) -> Result<String> {
        let ids = |parts: Vec<NodeId>| parts.into_iter().map(|p| (p.l, p.i)).collect();
        Ok(serde_json::to_string(&Self {
            count: c.t,
            low: c.low,
            view: ids(c.view),
            compact: ids(c.compact_view),
            merging: c.merging,
            compact_merging: c.compact_merging,
        })?)
    }
    fn decode(raw: &str) -> Result<Checkpoint> {
        let saved: Self = serde_json::from_str(raw).context("读取记忆进度失败")?;
        let ids = |parts: Vec<(u32, u64)>| -> Result<Vec<NodeId>> {
            parts
                .into_iter()
                .map(|(l, i)| {
                    ensure!(l < 63 && i < saved.count, "摘要编号无效");
                    Ok(NodeId::new(l, i))
                })
                .collect()
        };
        ensure!(
            saved.low.len() < 64
                && saved
                    .low
                    .iter()
                    .enumerate()
                    .all(|(l, &n)| n == saved.count >> l),
            "摘要树不完整"
        );
        Ok(Checkpoint {
            t: saved.count,
            low: saved.low,
            view: ids(saved.view)?,
            compact_view: ids(saved.compact)?,
            merging: saved.merging,
            compact_merging: saved.compact_merging,
        })
    }
}

struct Log<'a> {
    db: &'a Connection,
    stream: &'a str,
    error: Cell<bool>,
}

impl Store for Log<'_> {
    fn message(&self, i: u64) -> (Kind, String) {
        let entry = self.db.query_row(
            "SELECT kind,body FROM messages WHERE stream=?1 AND pos=?2",
            params![self.stream, i],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        );
        if let Ok((role, text)) = entry
            && let Some(kind) = Kind::parse(&role)
        {
            return (kind, text);
        }
        self.error.set(true);
        (Kind::Note, String::new())
    }
    fn node(&self, n: NodeId) -> Option<String> {
        let value = self.db.query_row(
            "SELECT body FROM nodes WHERE stream=?1 AND level=?2 AND idx=?3",
            params![self.stream, n.l, n.i],
            |r| r.get(0),
        );
        if value.is_err() {
            self.error.set(true)
        }
        value.ok()
    }
    fn failed(&self) -> bool {
        self.error.get()
    }
}

// A fallback for an omitted model summary or a higher merge. Keep both
// descendants visible without initiating a separate paid call for each node.
fn excerpt(text: &str, bytes: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.len() <= bytes {
        return flat;
    }
    let limit = (bytes - 5) / 2;
    format!(
        "{} … {}",
        optchat_core::cut_at_bytes(&flat, limit),
        &flat[flat.ceil_char_boundary(flat.len() - limit)..]
    )
}

impl Log<'_> {
    fn load(&self) -> Result<Memory> {
        let saved: Option<String> = self
            .db
            .query_row(
                "SELECT checkpoint FROM snapshots WHERE stream=?1",
                [self.stream],
                |r| r.get(0),
            )
            .optional()?;
        let count: u64 = self.db.query_row(
            "SELECT coalesce(max(pos)+1,0) FROM messages WHERE stream=?1",
            [self.stream],
            |r| r.get(0),
        )?;
        let Some(saved) = saved else {
            ensure!(count == 0, "缺少记忆进度");
            return Ok(Memory::new(BUDGET));
        };
        let checkpoint = Snapshot::decode(&saved)?;
        ensure!(checkpoint.t == count, "对话和记忆进度不一致");
        // The writer settles the entire batch before committing. There are no
        // out-of-order nodes above the checkpoint frontier.
        Memory::resume(&checkpoint, count, [], BUDGET, self).context("无法恢复摘要树")
    }
    fn check(&self) -> Result<()> {
        ensure!(!self.failed(), "车头记忆库缺失记录，未覆盖原数据。");
        Ok(())
    }
    fn summarize(&self, n: NodeId, summary: &str, merges: &Value) -> Result<String> {
        let proposed = match n.l {
            0 => None,
            1 => Some(summary),
            _ => merges.get(n.name()).and_then(Value::as_str),
        };
        if let Some(text) = proposed
            && !text.trim().is_empty()
            && !secret(text)
        {
            return Ok(excerpt(text, NODE));
        }
        if let Some((a, b)) = n.children() {
            let a = self.node(a).context("缺少前半段摘要")?;
            let b = self.node(b).context("缺少后半段摘要")?;
            return Ok(format!(
                "{} / {}",
                excerpt(&a, (NODE - 3) / 2),
                excerpt(&b, (NODE - 3) / 2)
            ));
        }
        let (kind, text) = self.message(n.i);
        self.check()?;
        Ok(excerpt(&format!("{}: {text}", kind.as_str()), NODE))
    }
    fn append(
        &self,
        mem: &mut Memory,
        kind: Kind,
        body: &str,
        request: &str,
        summary: &str,
        merges: &Value,
    ) -> Result<()> {
        let pos = mem.len();
        self.db.execute(
            "INSERT INTO messages(stream,pos,kind,body,ts,request) VALUES(?1,?2,?3,?4,?5,?6)",
            params![self.stream, pos, kind.as_str(), body, now(), request],
        )?;
        let id = self.db.last_insert_rowid();
        self.db.execute(
            "INSERT INTO search(rowid,terms) VALUES(?1,?2)",
            params![id, search::terms(body).join(" ")],
        )?;
        mem.append_in(self);
        loop {
            let jobs = mem.pump(self);
            self.check()?;
            if jobs.is_empty() {
                break;
            }
            for job in jobs {
                let (node, text, finish) = match job {
                    Work::Free { node, text } => (node, text, false),
                    Work::Model { node } => (node, self.summarize(node, summary, merges)?, true),
                };
                ensure!(!text.is_empty() && text.len() <= NODE, "无效的摘要长度");
                self.db.execute(
                    "INSERT INTO nodes(stream,level,idx,body,bytes) VALUES(?1,?2,?3,?4,?5)",
                    params![self.stream, node.l, node.i, text, text.len()],
                )?;
                if finish {
                    mem.complete_in(node, &text, self)?;
                }
            }
        }
        self.check()?;
        ensure!(mem.settled(), "尚有未处理的摘要");
        Ok(())
    }
}

impl Book {
    // The next pair closes at most one subtree per level. Ask for these
    // merges as part of the answer, never one extra paid call per node.
    pub(super) fn merge_inputs(&self, stream: &str) -> Result<Vec<Value>> {
        let log = self.log(stream);
        let end: u64 = self.conn.query_row(
            "SELECT coalesce(max(pos)+1,0)+2 FROM messages WHERE stream=?1",
            [stream],
            |r| r.get(0),
        )?;
        let mut result = Vec::new();
        for l in 2..=end.trailing_zeros().min(62) {
            let node = NodeId::new(l, (end >> l) - 1);
            let (left, _) = node.children().context("缺少合并节点")?;
            let text = log.node(left).context("缺少早期摘要")?;
            result.push(json!({"address":node.name(),"left":text}));
        }
        Ok(result)
    }

    #[cfg(test)]
    pub fn record(
        &mut self,
        stream: &str,
        request: &str,
        question: &str,
        reply: &str,
        summary: &str,
    ) -> Result<()> {
        self.record_turn(stream, request, question, reply, summary, &Value::Null)
    }

    #[cfg(test)]
    pub fn record_turn(
        &mut self,
        stream: &str,
        request: &str,
        question: &str,
        reply: &str,
        summary: &str,
        merges: &Value,
    ) -> Result<()> {
        self.save_turn(Turn {
            stream,
            request,
            question,
            reply,
            summary,
            merges,
            ops: &[],
            follow_up: &Value::Null,
        })
        .map(|_| ())
    }

    pub fn save_turn(&mut self, turn: Turn<'_>) -> Result<String> {
        let Turn {
            stream,
            request,
            question,
            reply,
            summary,
            merges,
            ops,
            follow_up,
        } = turn;
        let tx = self.conn.transaction()?;
        let log = Log {
            db: &tx,
            stream,
            error: Cell::new(false),
        };
        // A delayed replay is not a second turn.
        let duplicate: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM messages WHERE stream=?1 AND request=?2)",
            params![stream, request],
            |r| r.get(0),
        )?;
        if duplicate {
            return Ok(String::new());
        }
        let mut mem = log.load()?;
        let redacted = secret(question) || secret(reply);
        let (summary, merges) = if redacted {
            ("", &Value::Null)
        } else {
            (summary, merges)
        };
        log.append(
            &mut mem,
            Kind::User,
            retained(question),
            request,
            summary,
            merges,
        )?;
        log.append(
            &mut mem,
            Kind::Talk,
            retained(reply),
            request,
            summary,
            merges,
        )?;
        tx.execute("INSERT INTO snapshots VALUES(?1,?2) ON CONFLICT(stream) DO UPDATE SET checkpoint=excluded.checkpoint",params![stream, Snapshot::encode(mem.checkpoint())?])?;
        tx.execute(
            "INSERT OR REPLACE INTO settings VALUES('active',?1)",
            [stream],
        )?;
        let mut notice = String::new();
        if !redacted
            && (!ops.is_empty() || !follow_up.is_null())
            && dream::who("user", question) == Some("person")
        {
            let id = tx.query_row(
                "SELECT id FROM messages WHERE stream=?1 AND request=?2 AND kind='user'",
                params![stream, request],
                |r| r.get(0),
            )?;
            let person = dream::Line {
                id,
                who: "person",
                text: question.to_owned(),
                date: Local::now().to_rfc3339(),
            };
            // Daytime rules are kept with remember() as verified verbatim
            // preferences. Only Dream sees numbered text for standing rules.
            let allowed: Vec<_> = ops
                .iter()
                .filter(|op| op["path"] != files::RULES)
                .cloned()
                .collect();
            let result =
                review::apply(&tx, &allowed, &[person], &Default::default(), "turn", true)?;
            let n = result.written.len() + result.deleted.len();
            if n > 0 {
                notice = format!("\n\n已更新 {n} 项记忆 · 输入「记忆」查看");
            }
            if !result.dropped.is_empty() {
                notice += "\n部分记忆未通过校验，未保存。";
            }
            if !follow_up.is_null() {
                if let Some(line) = wake::from_turn(&tx, follow_up, question, Local::now())? {
                    notice += &format!("\n{line}");
                } else {
                    notice += "\n未设置定时跟进，请用「定时跟进 30m 内容」。";
                }
            }
            notes::purge(&tx)?;
        }
        tx.commit()?;
        Ok(notice)
    }

    fn log<'a>(&'a self, stream: &'a str) -> Log<'a> {
        Log {
            db: &self.conn,
            stream,
            error: Cell::new(false),
        }
    }

    pub(super) fn view(&self, stream: &str, recent: usize) -> Result<(String, u64)> {
        let log = self.log(stream);
        let mem = log.load()?;
        let end = mem.len().saturating_sub(recent as u64 * 2);
        let parts = mem
            .view()
            .iter()
            .copied()
            .filter(|n| n.start() < end)
            .collect::<Vec<_>>();
        let view = optchat_core::render_parts(&parts, &log);
        log.check()?;
        Ok((view.text, end))
    }

    pub(super) fn zoom(&self, stream: &str, address: &str) -> Result<String> {
        let (pos, count) = address.split_once('+').unwrap_or((address, "1"));
        let log = self.log(stream);
        let mem = log.load()?;
        let answer = optchat_core::zoom(&mem, &log, pos.parse()?, count.parse()?)
            .map_err(|_| anyhow::anyhow!("找不到这段记忆，输入「摘要」查看编号。"))?;
        log.check()?;
        Ok(answer)
    }
}
