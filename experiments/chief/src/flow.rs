//! A workspace owns a team. An approved plan owns frozen roles and member IDs.
//! Only predecessor artifacts travel between nodes, never an entire transcript.
use crate::DEFAULT_NAME;
use crate::workspace::{Agent, clean};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub enum Actor {
    #[default]
    Reader,
    Manual,
    Choose,
    ChooseAntigravity,
    Session(Agent),
    Syntax,
}

impl Actor {
    pub fn wants_session(&self) -> bool {
        matches!(self, Self::Choose | Self::ChooseAntigravity)
    }

    pub fn accepts(&self, agent: &Agent) -> bool {
        self.wants_session()
            && agent.idle
            && (*self != Self::ChooseAntigravity || agent.harness == "antigravity")
    }

    pub fn label(&self) -> String {
        match self {
            Self::Reader => "只读模型".into(),
            Self::Manual => "手动交付".into(),
            Self::ChooseAntigravity => "待选 Antigravity".into(),
            Self::Choose => "待选工作区会话".into(),
            Self::Syntax => "本机".into(),
            Self::Session(a) => format!("{} · {} [{}]", a.display_harness(), a.label, a.handle()),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Role {
    pub duty: String,
    #[serde(default)]
    pub actor: Actor,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Team {
    pub roles: BTreeMap<String, Role>,
    pub flows: BTreeMap<String, String>,
}

impl Default for Team {
    fn default() -> Self {
        serde_json::from_str(include_str!("templates.json")).expect("tested built-in templates")
    }
}

pub fn canonical(name: &str) -> &str {
    match name {
        "代码" | "code" => "开发",
        "research" => "科研",
        other => other,
    }
}
pub fn valid_name(s: &str) -> Result<()> {
    ensure!(
        !s.is_empty()
            && s.chars().count() <= 20
            && s.chars()
                .all(|c| c.is_alphanumeric() || c == '_' || c == '-')
            && s != DEFAULT_NAME
            && !s.eq_ignore_ascii_case("chief"),
        "名称用 1 到 20 个中文、字母、数字、下划线或短横线。{DEFAULT_NAME}是协调者。"
    );
    Ok(())
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum State {
    Planned,
    Running,
    Waiting,
    Returned,
    Failed,
    Uncertain,
    Skipped,
}

impl State {
    pub fn label(&self) -> &'static str {
        match self {
            Self::Planned => "未开始",
            Self::Running => "执行中",
            Self::Waiting => "等你交付",
            Self::Returned => "已交付",
            Self::Failed => "失败",
            Self::Uncertain => "待核实",
            Self::Skipped => "未执行",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Node {
    pub name: String,
    pub role: Role,
    pub round: bool,
    // References into this plan. No global task IDs or filenames are accepted as edges.
    pub needs: Vec<usize>,
    pub state: State,
    pub output: String,
}
impl Node {
    pub fn title(&self) -> String {
        if self.round {
            format!("{}·互评", self.name)
        } else {
            self.name.clone()
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Plan {
    pub name: String,
    pub expression: String,
    pub nodes: Vec<Node>,
}

fn stages(expression: &str) -> Result<Vec<(Vec<String>, bool)>> {
    ensure!(expression.len() <= 600, "结构过长");
    let expr = expression
        .replace("<->", "↔")
        .replace("->", "→")
        .replace('>', "→")
        .replace('＋', "+");
    let mut seen = BTreeSet::new();
    let mut stages = Vec::new();
    for part in expr.split('→') {
        let peer = part.contains('↔');
        ensure!(
            !(peer && part.contains('+')),
            "同一阶段用 + 并行，或用 ↔ 互评。"
        );
        let names: Vec<_> = part
            .split(['+', '↔'])
            .map(|s| s.trim().to_owned())
            .collect();
        ensure!(names.len() <= 6, "同一阶段最多 6 个角色");
        for name in &names {
            valid_name(name)?;
            ensure!(
                seen.insert(name.clone()),
                "角色「{name}」重复。互相评议请用 ↔，避免环形等待。"
            );
        }
        stages.push((names, peer));
    }
    ensure!(seen.len() <= 12, "一个结构最多 12 个角色");
    Ok(stages)
}

impl Team {
    pub fn define(&mut self, name: &str, expr: &str) -> Result<String> {
        valid_name(name)?;
        ensure!(name != "检查", "检查是固定的本机操作，请另取结构名。");
        let parsed = stages(expr)?;
        let mut parts = Vec::new();
        for (names, peer) in parsed {
            parts.push(names.join(if peer { " ↔ " } else { " + " }));
            for n in names {
                self.roles.entry(n.clone()).or_insert_with(|| Role {
                    duty: format!("承担「{n}」的职责，按目标交付有依据的结果。"),
                    actor: Actor::Reader,
                });
            }
        }
        self.flows.insert(name.into(), parts.join(" → "));
        Ok(self.plan(name)?.describe())
    }

    pub fn plan(&self, name: &str) -> Result<Plan> {
        // A one-off request must not change existing bindings or silently
        // fall back to a different provider. @ is not a user flow name.
        if name == "@agy" {
            let mut plan = Team::default().plan("单派")?;
            plan.nodes[0].role.actor = Actor::ChooseAntigravity;
            return Ok(plan);
        }
        let name = canonical(name);
        let expression = self
            .flows
            .get(name)
            .context("没有这个结构。输入「结构」查看。")?;
        let mut nodes = Vec::new();
        let mut needs = Vec::new();
        for (names, peer) in stages(expression)? {
            for round in 0..=usize::from(peer) {
                let start = nodes.len();
                for n in &names {
                    nodes.push(Node {
                        name: n.clone(),
                        role: self.roles.get(n).context("找不到角色")?.clone(),
                        needs: needs.clone(),
                        round: round == 1,
                        state: State::Planned,
                        output: String::new(),
                    });
                }
                needs = (start..nodes.len()).collect();
            }
        }
        Ok(Plan {
            name: name.into(),
            expression: expression.clone(),
            nodes,
        })
    }

    pub fn list(&self) -> String {
        self.flows
            .iter()
            .map(|(k, v)| format!("{k}  {v}"))
            .collect::<Vec<_>>()
            .join("\n")
    }

    pub fn bind(&mut self, name: &str, actor: Actor) -> Result<String> {
        let role = self
            .roles
            .get_mut(name)
            .context("请先用「角色 名称 职责」定义角色。")?;
        ensure!(role.actor != Actor::Syntax, "语法是固定的本机操作。");
        role.actor = actor;
        Ok(format!(
            "{name} ← {}\n对新任务生效，已有任务保留原安排。",
            role.actor.label()
        ))
    }
}

impl Plan {
    pub fn describe(&self) -> String {
        let mut out = format!(
            "{} · {DEFAULT_NAME}派工并收回最终成果\n{}\n",
            self.name, self.expression
        );
        for n in self.nodes.iter().filter(|n| !n.round) {
            out += &format!(
                "\n{} ← {}  {}",
                n.name,
                n.role.actor.label(),
                clean(&n.role.duty, 160)
            );
        }
        if self.nodes.iter().any(|n| n.round) {
            out += "\n↔ 先独立完成，再交换同组的第一轮成果，各修订一次。";
        }
        out
    }

    pub fn bind_next(&mut self, agent: Agent) -> Result<()> {
        let node = self
            .nodes
            .iter()
            .find(|n| n.role.actor.wants_session())
            .context("此结构没有待选角色")?;
        ensure!(
            node.role.actor.accepts(&agent),
            "该成员不可用或不符合指定的类型。"
        );
        let name = node.name.clone();
        for n in &mut self.nodes {
            if n.name == name {
                n.role.actor = Actor::Session(agent.clone());
            }
        }
        Ok(())
    }

    pub fn session_ids(&self) -> Result<BTreeSet<&str>> {
        let mut unique = BTreeSet::new();
        for n in self.nodes.iter().filter(|n| !n.round) {
            match &n.role.actor {
                Actor::Choose | Actor::ChooseAntigravity => bail!("请先为「{}」选择会话", n.name),
                Actor::Session(a) => ensure!(
                    unique.insert(a.session.as_str()),
                    "同一会话不能兼任不同角色，请调整绑定。"
                ),
                _ => {}
            }
        }
        Ok(unique)
    }

    pub fn permissions(&self) -> String {
        let mut calls = 0;
        let mut sends = 0;
        let mut manual = 0;
        for n in &self.nodes {
            match n.role.actor {
                Actor::Reader => calls += 1,
                Actor::Session(_) => sends += 1,
                Actor::Manual => manual += 1,
                _ => {}
            }
        }
        let mut out = String::new();
        if calls > 0 {
            out += &format!(
                "\n只读模型调用 {calls} 次。所选模型会收到目标、指定材料及该步的上游成果，不开放工具。"
            );
        }
        if sends > 0 {
            out += &format!(
                "\n已有会话派工 {sends} 次。沿用原会话权限，可能运行命令或写文件。跨角色转发的内容也会发给相应会话。"
            );
        }
        if self
            .nodes
            .iter()
            .any(|n| matches!(&n.role.actor,Actor::Session(a) if a.terminal.is_some()))
        {
            out += "\nAntigravity 终端会收到任务文本。若是已接入的终端，原窗口也会同步显示。仅在核实会话空闲时发送，不自动回答权限弹窗。";
        }
        if manual > 0 {
            out += &format!("\n手动交付 {manual} 次。确认后按提示输入成果。");
        }
        if calls + sends == 0 {
            out += "\n仅在本地执行。";
        }
        out
    }

    pub fn ready(&self) -> Vec<usize> {
        self.nodes
            .iter()
            .enumerate()
            .filter(|(_, n)| {
                n.state == State::Planned
                    && n.needs
                        .iter()
                        .all(|&i| self.nodes[i].state == State::Returned)
            })
            .map(|(i, _)| i)
            .collect()
    }

    pub fn handoff(&self, index: usize) -> String {
        let node = &self.nodes[index];
        node.needs
            .iter()
            .map(|&i| {
                let n = &self.nodes[i];
                format!("【{}】\n{}", n.title(), n.output)
            })
            .collect::<Vec<_>>()
            .join("\n\n")
    }

    pub fn trace(&self) -> String {
        self.nodes
            .iter()
            .enumerate()
            .map(|(i, n)| {
                let sources = if n.needs.is_empty() {
                    DEFAULT_NAME.to_owned()
                } else {
                    n.needs
                        .iter()
                        .map(|&j| self.nodes[j].title())
                        .collect::<Vec<_>>()
                        .join(" + ")
                };
                format!(
                    "{}. {sources} → {}  [{}]  {}",
                    i + 1,
                    n.title(),
                    n.state.label(),
                    n.role.actor.label()
                )
            })
            .collect::<Vec<_>>()
            .join("\n")
    }
}
