use super::*;
use notes::{FACT, LOOP, RULE};

pub const HELP: &str = "车头记忆 · 仅限当前工作区和项目\n\n记住 项目代号是水星\n偏好 请用中文回答\n待办 复核第 2 张表\n记忆 · 待办 · 记忆建议\n查看记忆 m1 · 修改记忆 m1 新内容 · 记忆历史 m1\n采纳 m1 · 忘记 m1 · 完成待办 m1\n执行 科研 ^m1 核对结论（派工前确认）\n\n回忆 关键词 · 原文 h1 · 日期 h1\n摘要 · 展开 0+2 · 记忆状态\n\n「整理记忆」会调用当前模型，提出建议，采纳后才生效。\n开启夜间整理 / 关闭夜间整理 · 开启跟进 / 关闭跟进\n「关闭 AI 对话」重置上下文。清空记忆需另行确认。";

pub enum Action<'a> {
    Save(&'static str, &'a str),
    Edit(&'a str, &'a str),
    Read(&'a str, &'a str),
    Review,
    Night(bool),
    Reminder(bool),
    Clear(bool),
}

pub fn parse(text: &str) -> Option<Action<'_>> {
    let text = text.trim();
    let (verb, rest) = text
        .split_once(|c: char| c.is_whitespace() || matches!(c, '：' | ':'))
        .unwrap_or((text, ""));
    let rest = rest.trim();
    match verb {
        "记住" | "请记住" | "记一下" | "笔记" => Some(Action::Save(FACT, rest)),
        "偏好" | "记住偏好" | "长期规则" => Some(Action::Save(RULE, rest)),
        "待办" | "添加待办" if !rest.is_empty() => Some(Action::Save(LOOP, rest)),
        "修改记忆" | "查看记忆" | "记忆历史" | "忘记" | "完成待办" | "采纳" => {
            Some(Action::Edit(verb, rest))
        }
        "记忆" | "记忆建议" | "记忆帮助" | "记忆状态" | "待办" | "摘要" | "回忆" | "原文"
        | "展开" | "日期" | "recall" | "zoom" => Some(Action::Read(verb, rest)),
        "整理记忆" if rest.is_empty() => Some(Action::Review),
        "开启夜间整理" | "关闭夜间整理" if rest.is_empty() => {
            Some(Action::Night(verb.starts_with('开')))
        }
        "开启跟进" | "关闭跟进" if rest.is_empty() => {
            Some(Action::Reminder(verb.starts_with('开')))
        }
        "清空记忆" => Some(Action::Clear(rest == "确认")),
        _ => {
            for prefix in ["请记住", "帮我记住", "记住"] {
                if let Some(body) = text.strip_prefix(prefix) {
                    let body = body.trim_start_matches(['，', ',', '：', ':', ' ']);
                    if !body.is_empty()
                        && !body.starts_with(['了', '吗', '的'])
                        && !body.ends_with(['?', '？'])
                    {
                        let kind = if ["以后", "今后", "从现在起"]
                            .iter()
                            .any(|p| body.starts_with(p))
                        {
                            RULE
                        } else {
                            FACT
                        };
                        return Some(Action::Save(kind, body));
                    }
                }
            }
            None
        }
    }
}

impl Book {
    pub fn run(&mut self, action: Action<'_>, stream: Option<&str>) -> Result<String> {
        match action {
            Action::Save(kind,body) => self.write(kind,body),
            Action::Edit(verb,rest) => self.edit(verb,rest),
            Action::Read(verb,args) => match verb {
                "记忆帮助" => Ok(HELP.into()),
                "记忆状态" => self.status(stream),
                "记忆建议" => self.list("建议"),
                "记忆" if args.is_empty() => self.list("记忆"),
                "待办" => self.list("待办"),
                "原文" | "日期" => self.original(args,verb=="日期"),
                "展开" | "zoom" => self.zoom(stream.context("当前还没有已开启的 AI 对话。")?,args),
                "摘要" => {
                    let Some(stream) = stream else {
                        return Ok("当前还没有已开启的 AI 对话。".into());
                    };
                    Ok(format!("当前对话摘要 · 用「展开 起点+条数」逐层查看\n{}",self.view(stream,0)?.0))
                }
                _ => self.recall(args),
            },
            Action::Night(enabled) => {
                let id = if enabled {stream.context("请先开启本工作区的 AI 对话。")?} else {""};
                self.set("night",id)?;
                let message = if enabled {
                    "已开启夜间整理。车头运行时，凌晨 2 至 5 点且空闲 30 分钟后，每天最多调用一次当前模型，可能产生费用。结果保存在「记忆建议」。更换模型后自动停用。"
                } else {
                    "已关闭夜间整理。"
                };
                Ok(message.into())
            }
            Action::Reminder(enabled) => {
                self.set("reminders",if enabled{"on"}else{"off"})?;
                let message=if enabled {
                    "已开启本地待办跟进。工作日 09:30、13:30、16:30 检查待办。仅在车头运行且有待办时提醒，不调用模型或执行任务。"
                } else {
                    "已关闭本地待办跟进。"
                };
                Ok(message.into())
            }
            Action::Clear(false) => Ok("输入「清空记忆 确认」删除本项目的 AI 记忆索引、对话副本、长期笔记、建议和待办。原生聊天历史、任务单及验收结论保留。".into()),
            Action::Clear(true) => {
                let tx=self.conn.transaction()?;
                tx.execute_batch("DELETE FROM messages; DELETE FROM nodes; DELETE FROM snapshots; DELETE FROM notes; DELETE FROM settings; INSERT INTO search(search) VALUES('optimize');")?;
                tx.commit()?;
                Ok("已清空本项目的车头记忆并关闭 AI 对话。聊天记录和任务单仍保留。".into())
            }
            Action::Review => bail!("请在工作区对话中整理记忆。"),
        }
    }

    fn status(&self, stream: Option<&str>) -> Result<String> {
        let (messages,nodes,notes):(i64,i64,i64)=self.conn.query_row("SELECT (SELECT count(*) FROM messages),(SELECT count(*) FROM nodes),(SELECT count(*) FROM notes WHERE proposal=0 AND closed=0)",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
        let night = self.setting("night")?;
        let review = if stream.is_some() && stream == night.as_deref() {
            "开"
        } else {
            "关"
        };
        let reminder = if self.setting("reminders")?.as_deref() == Some("on") {
            "开"
        } else {
            "关"
        };
        Ok(format!(
            "车头记忆 · 本项目\n已记录 {messages} 条 AI 消息 · {nodes} 个摘要节点 · {notes} 条生效记忆\n夜间整理 · {review}　待办跟进 · {reminder}\n\n发送「记忆帮助」查看用法。"
        ))
    }
}
