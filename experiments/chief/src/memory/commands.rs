use super::*;
use notes::{FACT, LOOP, RULE};

pub const HELP: &str = "车头记忆 · 限当前工作区和项目
同意 AI 对话后，车头会学习偏好、更新笔记和待办。换模型可续聊。
记住 项目代号是水星 · 偏好 请用中文回答
待办 复核第 2 张表 · 记忆 · 待办
查看记忆 m1 · 修改记忆 m1 新内容 · 记忆历史 m1
忘记 m1 · 完成待办 m1 · 执行 科研 ^m1 核对结论

回忆 关键词 · 原文 h1 · 日期 h1 · 摘要 · 展开 0+2
记忆状态 · 整理记忆 · 整理记录
开启夜间整理 / 关闭夜间整理

开启跟进 / 早间跟进 / 关闭跟进 · 跟进状态
定时跟进 30m 复核数据 · 定时跟进 2h ^m1
取消跟进 fu_编号 / 取消跟进 全部 · 跟进静默 22:00-08:00
跟进预算 1.5（美元，0 取消限制）· 定时派工
自动整理和跟进默认开启，可能产生额外模型费用。
「关闭 AI 对话」暂停后台调用并重置对话上下文。清空记忆需另行确认。";

pub enum Action<'a> {
    Save(&'static str, &'a str),
    Edit(&'a str, &'a str),
    Read(&'a str, &'a str),
    Review,
    Night(bool),
    Configure(&'a str, &'a str),
    Timer(&'a str),
    Dispatch(&'a str),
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
        "整理记录" => Some(Action::Read(verb, rest)),
        "整理记忆" if rest.is_empty() => Some(Action::Review),
        "开启夜间整理" | "关闭夜间整理" if rest.is_empty() => {
            Some(Action::Night(verb.starts_with('开')))
        }
        "开启跟进" | "早间跟进" | "关闭跟进" | "跟进状态" | "跟进静默" | "跟进预算"
        | "取消跟进" => Some(Action::Configure(verb, rest)),
        "定时跟进" => Some(Action::Timer(rest)),
        "定时派工" => Some(Action::Read(verb, rest)),
        "确认定时派工" => Some(Action::Dispatch(rest)),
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
                "定时派工"=>Ok("先发「成员」核对会话。发送「确认定时派工 30m 成员编号 任务原文」会授权车头到点向这个会话发送一次任务。原生聊天接收原文，Antigravity 终端会附上任务编号和回执要求。已有会话保留工具和文件权限，费用另计。".into()),
                "整理记录"=>self.dream_log(),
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
                self.set("night",if enabled{"on"}else{"off"})?;
                Ok(if enabled{"已开启自动整理。首次分批回填，此后在凌晨 2 至 5 点空闲 30 分钟后整理，可能产生模型费用。"}else{"已关闭夜间整理和自动回填。"}.into())
            }
            Action::Configure(verb,args)=>self.configure(verb,args),
            Action::Timer(args)=>{stream.context("请先同意开启 AI 对话。")?;self.timer(args,None)}
            Action::Dispatch(_)=>bail!("请在工作区确认定时派工。"),
            Action::Clear(false) => Ok("输入「清空记忆 确认」删除本项目的 AI 记忆索引、对话副本、长期笔记、建议和待办。原生聊天历史、任务单及验收结论保留。".into()),
            Action::Clear(true) => {
                let tx=self.conn.transaction()?;
                tx.execute_batch("DELETE FROM messages; DELETE FROM nodes; DELETE FROM snapshots; DELETE FROM notes; DELETE FROM settings; DELETE FROM forgotten; DELETE FROM dreams; DELETE FROM wake_runs; DELETE FROM followups; INSERT INTO search(search) VALUES('optimize');")?;
                tx.commit()?;
                Ok("已清空本项目的车头记忆并关闭 AI 对话。聊天记录和任务单仍保留。".into())
            }
            Action::Review => bail!("请在工作区对话中整理记忆。"),
        }
    }

    fn status(&self, stream: Option<&str>) -> Result<String> {
        let (messages,nodes,notes):(i64,i64,i64)=self.conn.query_row("SELECT (SELECT count(*) FROM messages),(SELECT count(*) FROM nodes),(SELECT count(*) FROM notes WHERE proposal=0 AND closed=0)",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
        let review = if self.night_enabled()? { "开" } else { "关" };
        let reminder = match self.mode()? {
            check_in::Mode::Auto => "自动",
            check_in::Mode::Mornings => "每天早间",
            check_in::Mode::Off => "关",
        };
        let enabled = if stream.is_some() {
            "已授权"
        } else {
            "等待同意，后台暂停"
        };
        Ok(format!(
            "车头记忆 · 本项目 · {enabled}\n已记录 {messages} 条 AI 消息 · {nodes} 个摘要节点 · {notes} 条生效记忆\n夜间整理 · {review}　待办跟进 · {reminder}\n\n发送「记忆帮助」查看用法。"
        ))
    }
}
