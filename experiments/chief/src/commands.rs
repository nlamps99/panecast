//! Text interface. Shortcuts resolve to the same workspace-owned plans as 执行.
use super::*;
use crate::flow::{Role, canonical, valid_name};

pub(super) fn member_list(rows: &[Agent]) -> String {
    rows.iter()
        .enumerate()
        .map(|(i, a)| {
            format!(
                "{} · {}  {}  {}  [{}]",
                i + 1,
                a.label,
                a.display_harness(),
                if a.idle {
                    "空闲"
                } else {
                    "忙碌或待核实"
                },
                a.handle()
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

impl Ledger {
    pub fn handle(
        &mut self,
        home: &Path,
        text: &str,
        request: &str,
        cancel: &AtomicBool,
    ) -> Result<String> {
        if !home.join("workspace.json").try_exists()? {
            return Ok(HOME.into());
        }
        let s = Scope::load(home)?;
        s.validate()?;
        let text = text.trim();
        let plain = text.trim_start_matches('/');
        let normalized = self.dialog.local(plain, &s)?;
        let input = normalized.as_deref().unwrap_or(plain);
        let (verb, args) = split(input);
        let id = &digest(format!("{}:{request}", s.key()))[..10];
        let (first, rest) = split(args);
        if let Some(action) = memory::parse(input) {
            return self.memory_command(home, &s, action, cancel);
        }
        match verb {
            "结构" | "团队" if args.is_empty() => Ok(format!(
                "工作区 · {}\n{}\n\n+ 同时开工   → 交接   ↔ 互评一轮\n输入「结构 名称」查看分工，「执行 名称 目标」发起任务。",
                s.label,
                self.team.list()
            )),
            "结构" | "团队" => Ok(self.team.plan(args)?.describe()),
            "编排" => self.team.define(canonical(first), rest),
            "角色" if args.is_empty() => Ok(self
                .team
                .roles
                .iter()
                .map(|(n, r)| format!("{n} ← {}  {}", r.actor.label(), r.duty))
                .collect::<Vec<_>>()
                .join("\n")),
            "角色" => {
                valid_name(first)?;
                ensure!(
                    !rest.is_empty() && rest.chars().count() <= 160,
                    "用法示例  角色 复核 检查每条结论的证据"
                );
                let role = self.team.roles.entry(first.into()).or_insert_with(|| Role {
                    actor: Actor::Reader,
                    duty: String::new(),
                });
                ensure!(role.actor != Actor::Syntax, "本机检查的范围固定。");
                role.duty = rest.into();
                Ok(format!(
                    "{first} ← {}  {rest}\n只影响新任务。",
                    role.actor.label()
                ))
            }
            "绑定" => {
                let actor = match rest {
                    "手动" => Actor::Manual,
                    "只读" => Actor::Reader,
                    "会话" => Actor::Choose,
                    s if s.eq_ignore_ascii_case("agy") || s.eq_ignore_ascii_case("antigravity") => {
                        Actor::ChooseAntigravity
                    }
                    handle => {
                        let rows = s.roster()?;
                        let mut matches = rows.iter().filter(|a| a.handle() == handle);
                        let a = matches.next().context(
                            "用「成员」查看本工作区的成员编号，或选择「手动」「只读」「会话」。",
                        )?;
                        ensure!(matches.next().is_none(), "成员编号重复，未绑定。");
                        Actor::Session(a.clone())
                    }
                };
                self.team.bind(first, actor)
            }
            "成员" | "会话" => {
                let rows = s.roster()?;
                if rows.is_empty() {
                    return Ok(format!(
                        "「{}」没有可核实的本地成员。请打开 Codex、Claude 或 Antigravity 聊天，或在本项目终端运行 agy 并启用 cmux 的 Antigravity 钩子。",
                        s.label
                    ));
                }
                Ok(format!(
                    "「{}」的成员\n{}\n绑定 角色名 成员编号   使用方括号内的编号。\n派给 agy 任务内容   只选本区空闲的 Antigravity。",
                    s.label,
                    member_list(&rows)
                ))
            }
            "选择" => {
                let (draft, rows) = self.choice.as_ref().context("没有正在选择成员的任务。")?;
                let pos = first
                    .parse::<usize>()
                    .context("输入「选择 1」这样的编号。")?;
                let agent = rows.get(pos.wrapping_sub(1)).context("编号不在候选中。")?;
                let mut draft = draft.clone();
                draft.plan.bind_next(agent.clone())?;
                self.choice = None;
                self.propose(&s, id, draft)
            }
            "派给"
                if first.eq_ignore_ascii_case("agy")
                    || first.eq_ignore_ascii_case("antigravity") =>
            {
                self.request(home, &s, id, "@agy", rest)
            }
            "执行" => self.request(home, &s, id, first, rest),
            "模型" | "当前模型" | "你用的是什么模型" | "你用的是什么模型？" => {
                Ok(format!(
                    "当前模型 · {}\n点击顶部头像可以修改当前工作区的模型。",
                    crate::model::for_scope(&s)?.label()
                ))
            }
            "问候" => Ok(dialog::welcome(&s)),
            "成员概览" => self.available(&s),
            "进度" | "status" | "任务" => Ok(self.progress(&s)),
            "拒绝对话" | "停用对话" => {
                if verb == "停用对话" {
                    memory::Book::open(home, &s)?.detach()?;
                }
                self.dialog = dialog::Dialog::default();
                Ok("已关闭 AI 对话。聊天记录仍在这里，成员和进度可以继续查。".into())
            }
            "旧版对话授权" => {
                Ok("车头已升级记忆功能。之前的问题没有发送，请再发一次并查看新的授权说明。".into())
            }
            "同意对话" => {
                let question = self.dialog.waiting.take().context("没有待发送的问题。")?;
                self.dialog.allowed = true;
                self.converse(home, &s, id, &question, cancel)
            }
            "详情" | "成果" | "交付" | "验收" | "确认" | "confirm" | "取消" | "cancel" =>
            {
                let pos = self.position(first)?;
                let t = &mut self.tasks[pos];
                match verb {
                    "详情" => return Ok(t.details()),
                    "成果" => {
                        let plan = t.plan.as_ref().context("旧版任务请查看详情。")?;
                        let idx = rest
                            .parse::<usize>()
                            .context("输入「成果 任务编号 步骤号」。")?;
                        let n = plan
                            .nodes
                            .get(idx.wrapping_sub(1))
                            .context("没有这个步骤。")?;
                        return Ok(format!("{} · {}\n{}", n.title(), n.state.label(), n.output));
                    }
                    "验收" => {
                        ensure!(t.phase == Phase::Reported, "只有成果收齐后才能验收。");
                        ensure!(
                            !rest.is_empty() && rest.chars().count() <= 500,
                            "请用「验收 编号 结论」写下至多 500 字的结论。"
                        );
                        t.accepted = Some(rest.into());
                        t.phase = Phase::Accepted;
                        return Ok(format!(
                            "已记录 #{} 的验收结论。只有显式引用才交给下一项任务。",
                            t.id
                        ));
                    }
                    "取消" | "cancel" => {
                        ensure!(
                            matches!(t.phase, Phase::Pending | Phase::Waiting),
                            "这项任务已结束。"
                        );
                        if let Some(plan) = t.plan.as_mut() {
                            plan.interrupted();
                        }
                        t.phase = Phase::Cancelled;
                        return Ok(format!("#{} 已取消，未开始的步骤不会执行。", t.id));
                    }
                    _ => {}
                }
                ensure!(
                    t.scope == scope_id(&s)?,
                    "项目目录或连接已改变，请重新创建任务。"
                );
                if verb == "交付" {
                    ensure!(t.phase == Phase::Waiting, "没有等待交付的步骤。");
                    let (step, output) = split(rest);
                    let number = step
                        .parse::<usize>()
                        .context("用「交付 任务编号 步骤号 成果内容」。")?;
                    let plan = t.plan.as_mut().context("没有待交付结构。")?;
                    let node = plan.nodes.get(number.wrapping_sub(1)).context("无此步骤")?;
                    ensure!(node.state == State::Waiting, "此步骤未等待交付。");
                    let role = node.name.clone();
                    plan.deliver(&role, output)?;
                } else {
                    ensure!(rest.is_empty(), "请只输入「确认 任务编号」。");
                    ensure!(
                        t.phase == Phase::Pending,
                        "任务已处理，未重复派工。输入「详情 {}」查看。",
                        t.id
                    );
                }
                self.advance(home, &s, pos, cancel)
            }
            // Compatibility shortcuts translate to data; the scheduler has no scenario cases.
            "科研" | "research" if first == "复算" => {
                let pair = rest
                    .split_whitespace()
                    .map(str::parse::<f64>)
                    .collect::<Result<Vec<_>, _>>()?;
                ensure!(pair.len() == 2, "用法示例  科研 复算 0.25 0.22");
                workers::compare(pair[0], pair[1])
            }
            "代码" | "code" if first == "检查" => self.request(home, &s, id, "检查", rest),
            "代码" | "code" if args.starts_with('@') => self.request(home, &s, id, "审阅", args),
            name if self.team.flows.contains_key(canonical(name)) => {
                let flow = canonical(name);
                if args.is_empty() {
                    return Ok(self.team.plan(flow)?.describe());
                }
                self.request(home, &s, id, flow, args)
            }
            "帮助" | "help" | "?" | "" => Ok(format!(
                "工作区 · {}\n项目 · {}\n\n{HELP}",
                s.label,
                s.cwd.display()
            )),
            _ if text.starts_with('/') => Ok("没有这个指令。输入「帮助」查看示例。".into()),
            _ => self.converse(home, &s, id, text, cancel),
        }
    }
}

impl Ledger {
    fn memory_command(
        &mut self,
        home: &Path,
        s: &Scope,
        action: memory::Action<'_>,
        cancel: &AtomicBool,
    ) -> Result<String> {
        use memory::Action;
        let mut book = memory::Book::open(home, s)?;
        let show_all = matches!(action, Action::Read("记忆", ""));
        let reset = matches!(action, Action::Edit("忘记", _) | Action::Clear(true));
        if self.dialog.allowed {
            match crate::model::for_scope(s) {
                Ok(engine) => self.dialog.select(&engine),
                Err(_) => self.dialog = dialog::Dialog::default(),
            }
        }
        let stream = self
            .dialog
            .stream
            .as_deref()
            .filter(|_| self.dialog.allowed);
        if let Action::Dispatch(args) = action {
            stream.context("请先同意开启 AI 对话。")?;
            let (time, rest) = split(args);
            let (handle, goal) = split(rest);
            let rows = s.roster()?;
            let mut found = rows.iter().filter(|a| a.handle() == handle);
            let agent = found.next().context("用「成员」核实当前会话编号。")?;
            ensure!(
                found.next().is_none() && !goal.is_empty(),
                "请指定唯一会话和任务原文。"
            );
            return book.timer(&format!("{time} {goal}"), Some(agent));
        }
        if matches!(action, Action::Review) {
            let id = stream.context("请先在本项目发一条自由提问，并同意开启 AI 对话。")?;
            let engine = self.dialog.engine.as_ref().context("缺少当前模型。")?;
            return book.review_priced(id, &engine.label(), chrono::Local::now(), |prompt| {
                let reply = workers::metered(engine, prompt, None, cancel)?;
                s.validate()?;
                ensure!(
                    !cancel.load(Ordering::Acquire)
                        && scope_id(&Scope::load(home)?)? == scope_id(s)?
                        && &crate::model::for_scope(s)? == engine,
                    "项目或模型已改变，未保存整理结果。"
                );
                Ok(reply)
            });
        }
        let mut text = book.run(action, stream)?;
        if reset {
            self.dialog = dialog::Dialog::default();
            self.choice = None;
        }
        if show_all {
            let stamp = scope_id(s)?;
            let accepted = self
                .tasks
                .iter()
                .rev()
                .filter(|t| t.scope == stamp)
                .filter_map(|t| {
                    t.accepted
                        .as_ref()
                        .map(|note| format!("#{} · {note}", t.id))
                })
                .take(12)
                .collect::<Vec<_>>();
            if !accepted.is_empty() {
                text += &format!(
                    "\n\n验收结论\n{}\n用「执行 结构名 ^编号 目标」引用一条结论。",
                    accepted.join("\n")
                );
            }
            text += "\n发送「记忆帮助」查看用法。";
        }
        Ok(text)
    }
}
