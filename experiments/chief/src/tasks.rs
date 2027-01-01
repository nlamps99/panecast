use crate::{
    digest,
    flow::{Actor, Plan, State, Team},
    memory, save, workers,
    workspace::{Agent, Scope, clean},
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};

#[path = "commands.rs"]
mod commands;
#[path = "dialog.rs"]
mod dialog;
pub use dialog::{PROMPTS, welcome};

pub const HELP: &str = "点聊天顶部头像选择模型，发送「当前模型」查看选择。输入「关闭 AI 对话」停止发送。\n\
发送「记忆帮助」可查看长期笔记、历史检索和待办。\n\
先看「结构」或「结构 科研」。同一工作区可保存多套协作方式。\n\
编排 评审 甲 + 乙 → 丙   独立交付后汇合\n\
编排 讨论 甲 ↔ 乙 → 丙   互评一轮后汇合\n\
角色 甲 检查前提和反例   定义职责\n\
派给 agy 核对表格   先选中本区 Antigravity，再确认\n\
成员   查看本区聊天和 Antigravity 终端\n\
绑定 甲 手动   也可选「只读」或成员编号\n\
执行 评审 @note.md 核对主张   先预览，再确认\n\
代码 修复登录  ·  科研 @paper.md 核查表 2\n\
进度 · 详情 编号 · 成果 编号 步骤号 · 记忆\n\
本机可试「代码 检查 @test.py」和「科研 复算 0.25 0.22」。";

pub const HOME: &str = "DR2 · 车头\n点击左侧工作区名称旁的皇冠，打开对话后点顶部头像选择模型。每个工作区有自己的成员、角色、协作结构和记忆。全局 Home 不调取项目内容。";

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
enum Phase {
    Pending,
    Running,
    Waiting,
    Reported,
    Accepted,
    Unknown,
    Cancelled,
    Blocked,
}

#[derive(Serialize, Deserialize)]
struct Task {
    #[serde(default)]
    engine: Option<crate::model::Engine>,
    id: String,
    goal: String,
    file: Option<String>,
    version: Option<String>,
    scope: String,
    phase: Phase,
    // v0.1 history remains readable. Its old pending operations are never replayed.
    #[serde(default)]
    plan: Option<Plan>,
    #[serde(default)]
    memory: Option<String>,
    #[serde(default)]
    accepted: Option<String>,
    reply: String,
}

#[derive(Serialize, Deserialize, Clone)]
struct Draft {
    plan: Plan,
    goal: String,
    file: Option<String>,
    memory: Option<String>,
    scope: String,
}

#[derive(Default, Serialize, Deserialize)]
pub struct Ledger {
    pub conversation: String,
    pub through: u64,
    pub outbox: Option<(String, String)>,
    #[serde(default)]
    team: Team,
    #[serde(default)]
    dialog: dialog::Dialog,
    #[serde(default)]
    choice: Option<(Draft, Vec<Agent>)>,
    tasks: Vec<Task>,
}

fn scope_id(s: &Scope) -> Result<String> {
    Ok(digest(serde_json::to_vec(&(
        s.key(),
        &s.cwd,
        &s.cli,
        &s.socket,
    ))?))
}

fn preview(text: &str, limit: usize) -> String {
    let mut out = text.chars().take(limit).collect::<String>();
    if out.len() < text.len() {
        out += "…（请用「成果 任务编号 步骤号」查看全文）";
    }
    out
}

fn split(s: &str) -> (&str, &str) {
    let (a, b) = s
        .trim()
        .split_once(char::is_whitespace)
        .unwrap_or((s.trim(), ""));
    (a, b.trim())
}

impl Task {
    fn summary(&self) -> String {
        let kind = self
            .plan
            .as_ref()
            .map(|p| p.name.as_str())
            .unwrap_or("旧版记录");
        let phase = match self.phase {
            Phase::Pending => "待确认",
            Phase::Running => "执行中",
            Phase::Waiting => "等你交付",
            Phase::Reported => "已收齐，待验收",
            Phase::Accepted => "已验收",
            Phase::Unknown => "回执不明",
            Phase::Cancelled => "已取消",
            Phase::Blocked => "未完成",
        };
        format!("#{} · {kind} · {phase}  {}", self.id, clean(&self.goal, 52))
    }

    fn details(&self) -> String {
        let mut out = self.summary();
        if let Some(plan) = &self.plan {
            out += &format!("\n{}\n{}", plan.expression, plan.trace());
            if let Some(name) = &self.file {
                out += &format!(
                    "\n材料 · {}  {}",
                    clean(name, 200),
                    self.version
                        .as_deref()
                        .and_then(|s| s.get(..12))
                        .unwrap_or("")
                );
            }
            if let Some(memory) = &self.memory {
                out += &format!("\n引用 · {memory}");
            }
            if self.phase == Phase::Pending {
                out += &format!(
                    "{}\n确认 {}   或   取消 {}",
                    plan.permissions(),
                    self.id,
                    self.id
                );
            }
            if self.phase == Phase::Waiting {
                for (i, n) in plan
                    .nodes
                    .iter()
                    .enumerate()
                    .filter(|(_, n)| n.state == State::Waiting)
                {
                    out += &format!(
                        "\n\n{} · {}\n{}",
                        n.title(),
                        n.role.duty,
                        preview(&plan.handoff(i), 650)
                    );
                    out += &format!("\n交付 {} {} 成果内容", self.id, i + 1);
                }
            }
            if self.phase == Phase::Reported {
                out += &format!("\n验收 {} 结论   将你的结论留在本工作区。", self.id);
            }
        }
        if !self.reply.is_empty() {
            out += &format!("\n\n{}", self.reply);
        }
        if let Some(note) = &self.accepted {
            out += &format!("\n验收结论 · {note}");
        }
        out
    }

    fn material(&self, s: &Scope) -> Result<String> {
        let Some(file) = &self.file else {
            return Ok(String::new());
        };
        let text = workers::source(&s.cwd, file)?;
        ensure!(
            Some(digest(&text)) == self.version,
            "文件内容已变，请重新提交请求以确认新版本。"
        );
        Ok(text)
    }

    fn finish(&mut self, cancel: &AtomicBool) {
        let Some(plan) = self.plan.as_ref() else {
            return;
        };
        self.phase = if plan.nodes.iter().any(|n| n.state == State::Uncertain) {
            Phase::Unknown
        } else if cancel.load(Ordering::Acquire)
            || plan
                .nodes
                .iter()
                .any(|n| n.state == State::Failed || n.state == State::Skipped)
        {
            Phase::Blocked
        } else if plan.nodes.iter().all(|n| n.state == State::Returned) {
            Phase::Reported
        } else {
            Phase::Waiting
        };

        let mut reports = Vec::new();
        for (i, n) in plan.nodes.iter().enumerate() {
            // The full per-node record is always addressable. Keep the main reply short.
            if !n.output.is_empty()
                && (self.phase != Phase::Reported
                    || !plan.nodes.iter().any(|x| x.needs.contains(&i)))
            {
                let mut report = n.output.chars().take(880).collect::<String>();
                if report.len() < n.output.len() {
                    report += &format!("…  完整内容见「成果 {} {}」", self.id, i + 1);
                }
                reports.push(format!("{} · {report}", n.title()));
            }
        }
        self.reply = reports.join("\n\n");
    }
}

impl Ledger {
    pub fn load(path: &Path, conversation: &str) -> Result<Self> {
        if !path.try_exists()? {
            return Ok(Self {
                conversation: conversation.into(),
                ..Default::default()
            });
        }
        let mut ledger: Self = serde_json::from_slice(&fs::read(path)?)?;
        ensure!(
            ledger.conversation == conversation,
            "对话身份变更，未执行旧任务"
        );
        for t in &mut ledger.tasks {
            if t.phase == Phase::Running {
                if let Some(plan) = t.plan.as_mut() {
                    plan.interrupted();
                }
                t.phase = Phase::Unknown;
                t.reply = "执行曾中断，已保存收到的成果。请核对原会话，未自动重发。".into();
            } else if t.phase == Phase::Pending && t.plan.is_none() {
                t.phase = Phase::Blocked;
                t.reply = "旧版待办请按新结构重新创建。".into();
            }
        }
        Ok(ledger)
    }

    fn position(&self, key: &str) -> Result<usize> {
        self.tasks
            .iter()
            .position(|t| t.id == key.trim_start_matches('#'))
            .context("本工作区没有这个任务。输入「进度」查看编号。")
    }

    fn request(
        &mut self,
        home: &Path,
        s: &Scope,
        id: &str,
        flow: &str,
        args: &str,
    ) -> Result<String> {
        self.choice = None;
        let (memory, args) = if let Some(reference) = args.strip_prefix('^') {
            let (key, rest) = split(reference);
            let note = if key.starts_with('m') {
                memory::Book::open(home, s)?.reference(key)?
            } else {
                let prior = &self.tasks[self.position(key)?];
                ensure!(prior.phase == Phase::Accepted, "只能引用已验收的结论。");
                ensure!(
                    prior.scope == scope_id(s)?,
                    "这条结论来自不同的项目或连接，请核对原任务。"
                );
                format!(
                    "#{} · {}",
                    prior.id,
                    prior.accepted.as_deref().context("结论缺失")?
                )
            };
            (Some(note), rest)
        } else {
            (None, args)
        };
        let (file, goal) = if let Some(input) = args.strip_prefix('@') {
            let (filename, goal) = split(input);
            ensure!(!filename.is_empty(), "请输入相对文件名。");
            (Some(filename.to_owned()), goal)
        } else {
            (None, args)
        };
        ensure!(
            !goal.is_empty() || file.is_some(),
            "请输入目标或 @项目内文件。"
        );
        ensure!(goal.len() <= 48000, "材料过长，请改用项目文件。");
        let goal = if goal.is_empty() {
            format!("按各角色职责处理 {}", file.as_deref().unwrap_or_default())
        } else {
            goal.to_string()
        };
        let draft = Draft {
            plan: self.team.plan(flow)?,
            file,
            goal,
            memory,
            scope: scope_id(s)?,
        };
        self.propose(s, id, draft)
    }

    fn propose(&mut self, s: &Scope, id: &str, mut draft: Draft) -> Result<String> {
        ensure!(
            draft.scope == scope_id(s)?,
            "项目目录或连接已改变，请重新创建任务。"
        );
        let plan = &mut draft.plan;
        let (roster, hints) = if plan
            .nodes
            .iter()
            .any(|n| matches!(n.role.actor, Actor::Session(_)) || n.role.actor.wants_session())
        {
            s.roster_with_hints()?
        } else {
            Default::default()
        };
        for node in &plan.nodes {
            match &node.role.actor {
                Actor::Session(agent) => ensure!(
                    roster
                        .iter()
                        .any(|a| a.identity == agent.identity && a.idle),
                    "「{}」绑定的会话忙碌、离开或被替换。未派工。",
                    node.name
                ),
                Actor::Syntax => ensure!(
                    draft.file.is_some() && node.needs.is_empty() && !node.round,
                    "本机语法检查只能读取指定文件，且须位于首轮。"
                ),
                _ => {}
            }
        }
        while let Some(n) = plan.nodes.iter().find(|n| n.role.actor.wants_session()) {
            let available: Vec<_> = roster
                .iter()
                .filter(|a| {
                    let in_use = plan.nodes.iter().any(|node| match &node.role.actor {
                        Actor::Session(bound) => bound.session == a.session,
                        _ => false,
                    });
                    n.role.actor.accepts(a) && !in_use
                })
                .cloned()
                .collect();
            if n.role.actor == Actor::ChooseAntigravity && available.is_empty() {
                if !hints.is_empty() {
                    return Ok(format!(
                        "没有可用的 Antigravity，未改派给其他成员。\n{hints}"
                    ));
                }
                return Ok("当前没有已核实且空闲的 Antigravity。可在本项目终端启动 agy，完成登录和权限确认，等它空闲后再试。未改派给其他成员。".into());
            }
            ensure!(
                !available.is_empty(),
                "「{}」没有可核实的空闲会话。可先打开 Codex、Claude、Antigravity 聊天或在本项目启动 agy，或用「绑定 {} 手动」替代。",
                s.label,
                n.name
            );
            if available.len() == 1 {
                plan.bind_next(available[0].clone())?;
            } else {
                let msg = format!(
                    "为「{}」选择一位成员\n{}\n输入「选择 1」后再确认。",
                    n.name,
                    commands::member_list(&available)
                );
                self.choice = Some((draft, available));
                return Ok(msg);
            }
        }
        plan.session_ids()?;
        let version = draft
            .file
            .as_ref()
            .map(|name| workers::source(&s.cwd, name).map(digest))
            .transpose()?;
        let mut msg = format!(
            "#{id} · {} · 待确认\n目标 · {}\n{}",
            s.label,
            clean(&draft.goal, 350),
            plan.describe()
        );
        if let (Some(name), Some(hash)) = (&draft.file, &version) {
            msg += &format!("\n材料 · {} · {}", s.cwd.join(name).display(), &hash[..12]);
        }
        if let Some(memory) = &draft.memory {
            msg += &format!("\n引用 · {memory}");
        }
        let engine = plan
            .nodes
            .iter()
            .any(|node| node.role.actor == Actor::Reader)
            .then(|| crate::model::for_scope(s))
            .transpose()?;
        if let Some(ref selected) = engine {
            msg += &format!("\n只读模型 · {}", selected.label());
        }
        msg += &format!("{}\n确认 {id}   或   取消 {id}", plan.permissions());
        if s.is_page() {
            msg += "\n也可以直接回复「确认」或「取消」。";
        }
        self.dialog.offered = Some(id.into());
        self.tasks.push(Task {
            engine,
            id: id.into(),
            scope: draft.scope,
            goal: draft.goal,
            file: draft.file,
            version,
            phase: Phase::Pending,
            plan: Some(draft.plan),
            memory: draft.memory,
            accepted: None,
            reply: String::new(),
        });
        Ok(msg)
    }

    fn advance(
        &mut self,
        home: &Path,
        s: &Scope,
        pos: usize,
        cancel: &AtomicBool,
    ) -> Result<String> {
        let t = &mut self.tasks[pos];
        let material = match t.material(s) {
            Ok(text) => text,
            Err(err) => {
                t.phase = Phase::Blocked;
                if let Some(plan) = &mut t.plan {
                    plan.interrupted()
                }
                t.reply = err.to_string();
                return Ok(t.details());
            }
        };
        let mut plan = t.plan.clone().context("请按新结构重新创建任务。")?;
        t.phase = Phase::Running;
        let (id, goal, file, memory) = (
            t.id.clone(),
            t.goal.clone(),
            t.file.clone(),
            t.memory.clone(),
        );
        let engine = t.engine.clone();
        let inputs = workers::Inputs {
            engine: engine.as_ref(),
            task: &id,
            goal: &goal,
            file: file.as_deref(),
            material: &material,
            memory: memory.as_deref(),
        };
        let path = home.join("tasks.json");
        plan.advance(
            cancel,
            |d| workers::run(s, &inputs, d, cancel),
            |current| {
                self.tasks[pos].plan = Some(current.clone());
                save(&path, self)
            },
        )?;
        let t = &mut self.tasks[pos];
        t.plan = Some(plan);
        t.finish(cancel);
        let mut text = t.details();
        if t.phase == Phase::Reported
            && memory::final_report(&t.reply)
            && memory::location(home, s)?.exists()
            && memory::Book::open(home, s)
                .and_then(|book| book.agent_done(&format!("a{}", pos + 1)))
                .is_err()
        {
            text += "\n待办状态未同步，下次跟进时会重新核对。";
        }
        Ok(text)
    }
}

/// Read only the last atomic checkpoint. This path never sends a message,
/// takes over the terminal binding or wakes an agent.
pub fn status(home: &Path, scope: &Scope, key: Option<&str>) -> Result<String> {
    let path = home.join("tasks.json");
    if !path.try_exists()? {
        return Ok(format!("「{}」还没有任务。", scope.label));
    }
    let snapshot: Ledger = serde_json::from_slice(&fs::read(path)?)?;
    scope.validate()?;
    if let Some(id) = key {
        let task = &snapshot.tasks[snapshot.position(id)?];
        return Ok(task.details());
    }
    let mut result = format!("工作区 · {}  ·  最新保存的进度", scope.label);
    for t in snapshot.tasks.iter().rev().take(15) {
        result += &format!("\n{}", t.summary());
        if matches!(t.phase, Phase::Running | Phase::Waiting)
            && let Some(p) = &t.plan
        {
            result += &format!("\n{}", p.trace());
        }
    }
    if snapshot.tasks.is_empty() {
        result += "\n还没有任务。"
    }
    Ok(result)
}

impl Ledger {
    pub fn review_scope<'a>(
        &'a self,
        s: &Scope,
    ) -> Result<Option<(&'a str, &'a crate::model::Engine)>> {
        if !self.dialog.auto_memory || !self.dialog.allowed || self.dialog.scope != scope_id(s)? {
            return Ok(None);
        }
        Ok(self
            .dialog
            .stream
            .as_deref()
            .zip(self.dialog.engine.as_ref()))
    }
}

impl Ledger {
    /// Only status and locally verified terminal states enter a check-in.
    /// File contents, task evidence and agent transcripts never accompany it.
    pub fn follow_status(&self, s: &Scope) -> Result<serde_json::Value> {
        let stamp = scope_id(s)?;
        let mut data = serde_json::json!({});
        for (i, t) in self
            .tasks
            .iter()
            .enumerate()
            .filter(|(_, t)| t.scope == stamp)
            .rev()
            .take(64)
        {
            let done = t.phase == Phase::Accepted
                || (t.phase == Phase::Reported && memory::final_report(&t.reply));
            data[format!("a{}", i + 1)] =
                serde_json::json!({"id":t.id,"phase":t.phase,"final":done});
        }
        Ok(data)
    }
}
