//! Scheduling depends on the approved plan and returned artifacts only.
//! The coordinator chooses when to run; adapters choose how to run one role.
use crate::flow::{Actor, Node, Plan, State};
use anyhow::{Context, Result, ensure};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
};

#[derive(Debug)]
pub struct Dispatch {
    pub index: usize,
    pub node: Node,
    pub upstream: String,
}

impl Plan {
    pub fn deliver(&mut self, name: &str, body: &str) -> Result<()> {
        ensure!(
            !body.trim().is_empty() && body.len() <= 12_000,
            "请提交 1 到 12000 字节的成果。"
        );
        let n = self
            .nodes
            .iter_mut()
            .find(|n| n.name == name && n.role.actor == Actor::Manual && n.state == State::Waiting)
            .context("该角色当前没有等待交付的步骤。")?;
        n.output = body.trim().into();
        n.state = State::Returned;
        Ok(())
    }

    pub fn interrupted(&mut self) {
        for node in &mut self.nodes {
            match node.state {
                State::Running => {
                    node.state = State::Uncertain;
                    node.output = "中断，需核对原执行记录。".into();
                }
                State::Planned | State::Waiting => node.state = State::Skipped,
                _ => {}
            }
        }
    }

    /// A checkpoint precedes each batch of external calls and follows each receipt.
    /// No result from a concurrent sibling is visible until all dependencies return.
    pub fn advance(
        &mut self,
        cancel: &AtomicBool,
        run: impl Fn(Dispatch) -> Result<String> + Sync,
        mut checkpoint: impl FnMut(&Plan) -> Result<()>,
    ) -> Result<()> {
        loop {
            if cancel.load(Ordering::Acquire)
                || self
                    .nodes
                    .iter()
                    .any(|n| matches!(n.state, State::Failed | State::Uncertain))
            {
                self.interrupted();
                return checkpoint(self);
            }
            let batch = self.ready();
            if batch.is_empty() {
                return checkpoint(self);
            }
            let mut jobs = Vec::new();
            for i in batch {
                if self.nodes[i].role.actor == Actor::Manual {
                    self.nodes[i].state = State::Waiting;
                    continue;
                }
                self.nodes[i].state = State::Running;
                jobs.push(Dispatch {
                    index: i,
                    node: self.nodes[i].clone(),
                    upstream: self.handoff(i),
                });
            }
            checkpoint(self)?;
            thread::scope(|scope| -> Result<()> {
                let (tx, rx) = mpsc::channel();
                for job in jobs {
                    let tx = tx.clone();
                    let run = &run;
                    scope.spawn(move || {
                        let index = job.index;
                        let result =
                            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run(job)))
                                .unwrap_or_else(|_| Err(anyhow::anyhow!("执行器意外退出")));
                        let _ = tx.send((index, result));
                    });
                }
                drop(tx);
                for (i, result) in rx {
                    let n = &mut self.nodes[i];
                    let stopped = cancel.load(Ordering::Acquire);
                    let (state, output) = match result {
                        Ok(text) if !stopped && !text.trim().is_empty() => (State::Returned, text),
                        Err(reason) if reason.is::<crate::workspace::NotSent>() => {
                            (State::Failed, reason.to_string())
                        }
                        other => {
                            let uncertain = matches!(n.role.actor, Actor::Session(_));
                            let state = if uncertain {
                                State::Uncertain
                            } else {
                                State::Failed
                            };
                            let text = if stopped {
                                "已停止等待，原会话的操作可能仍在运行。".into()
                            } else {
                                other
                                    .err()
                                    .map(|e| e.to_string())
                                    .unwrap_or_else(|| "没有收到成果。".into())
                            };
                            (state, text)
                        }
                    };
                    n.state = state;
                    n.output = output;
                    checkpoint(self)?;
                }
                Ok(())
            })?;
        }
    }
}
