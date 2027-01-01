use crate::flow::{Actor, State, Team};
use crate::workspace::Agent;
use anyhow::bail;
use std::sync::{
    Mutex,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};
use std::time::{Duration, Instant};

#[test]
fn templates_are_data_and_plans_are_immutable() {
    let mut team = Team::default();
    for name in team.flows.keys() {
        team.plan(name).unwrap();
    }
    let first = team.plan("科研").unwrap();
    let second = team.plan("开发").unwrap();
    assert_eq!(first.ready(), [0, 1]);
    assert_eq!(second.ready(), [0]);
    assert_eq!(second.nodes[3].needs, [1, 2]);
    team.define("科研", "原文 -> 复算 -> 综合").unwrap();
    team.bind("原文", Actor::Manual).unwrap();
    assert_eq!(team.plan("科研").unwrap().ready(), [0]);
    assert_eq!(first.nodes[0].role.actor, Actor::Reader);
    assert_eq!(first.ready(), [0, 1]);
    assert!(first.describe().contains("车头派工"));
    assert!(first.trace().contains("车头 → 原文"));
    for expr in [
        "甲+",
        "甲++乙",
        "甲->甲",
        "甲↔乙+丙",
        "Chief",
        "车头",
        "甲->乙->甲",
        "甲+乙+丙+丁+戊+己+庚",
    ] {
        assert!(team.define("科研", expr).is_err(), "{expr}");
    }
    assert_eq!(team.plan("科研").unwrap().nodes[1].needs, [0]);
}

#[test]
fn fan_out_runs_concurrently_and_only_explicit_edges_carry_reports() {
    let mut team = Team::default();
    team.define("试验", "甲+乙>丙>丁").unwrap();
    let mut plan = team.plan("试验").unwrap();
    let count = AtomicUsize::new(0);
    let stamped = AtomicBool::new(false);
    plan.advance(
        &AtomicBool::new(false),
        |d| {
            assert!(stamped.load(Ordering::Acquire));
            match d.index {
                0 | 1 => {
                    count.fetch_add(1, Ordering::AcqRel);
                    let deadline = Instant::now() + Duration::from_secs(3);
                    while count.load(Ordering::Acquire) != 2 {
                        assert!(Instant::now() < deadline);
                        std::thread::yield_now();
                    }
                    assert_eq!(d.upstream, "");
                }
                2 => assert_eq!(d.upstream, "【甲】\nresult-0\n\n【乙】\nresult-1"),
                3 => assert_eq!(d.upstream, "【丙】\nresult-2"),
                _ => unreachable!(),
            }
            Ok(format!("result-{}", d.index))
        },
        |p| {
            if p.nodes[0].state == State::Running && p.nodes[1].state == State::Running {
                stamped.store(true, Ordering::Release);
            }
            Ok(())
        },
    )
    .unwrap();
    assert!(plan.nodes.iter().all(|n| n.state == State::Returned));
}

#[test]
fn reciprocal_exchange_is_one_bounded_round_not_recursion() {
    let mut plan = Team::default().plan("互评").unwrap();
    let seen = Mutex::new(vec![]);
    plan.advance(
        &AtomicBool::new(false),
        |d| {
            seen.lock().unwrap().push((d.index, d.upstream));
            Ok(format!("稿件{}", d.index))
        },
        |_| Ok(()),
    )
    .unwrap();
    let mut rows = seen.into_inner().unwrap();
    rows.sort();
    assert_eq!(rows.len(), 5);
    assert!(rows[0].1.is_empty() && rows[1].1.is_empty());
    assert_eq!(rows[2].1, rows[3].1);
    assert!(rows[2].1.contains("稿件0") && rows[2].1.contains("稿件1"));
    assert!(
        rows[4].1.contains("稿件2") && rows[4].1.contains("稿件3") && !rows[4].1.contains("稿件0")
    );
}

#[test]
fn no_forwarding_after_failure_stop_or_failed_checkpoint() {
    let mut p = Team::default().plan("科研").unwrap();
    p.advance(
        &AtomicBool::new(false),
        |d| {
            if d.index == 1 {
                bail!("failed")
            }
            Ok("kept".into())
        },
        |_| Ok(()),
    )
    .unwrap();
    assert_eq!(p.nodes[0].output, "kept");
    assert_eq!(p.nodes[1].state, State::Failed);
    assert_eq!(p.nodes[2].state, State::Skipped);
    let mut p = Team::default().plan("串行").unwrap();
    let calls = AtomicUsize::new(0);
    let run = |_| {
        calls.fetch_add(1, Ordering::AcqRel);
        Ok("must not run".to_string())
    };
    let mut other = p.clone();
    assert!(
        p.advance(&AtomicBool::new(false), run, |_| bail!("disk full"))
            .is_err()
    );
    other
        .advance(&AtomicBool::new(true), run, |_| Ok(()))
        .unwrap();
    assert_eq!(calls.into_inner(), 0);
}

#[test]
fn manual_handoffs_resume_without_replaying_completed_steps() {
    let mut team = Team::default();
    team.bind("审查", Actor::Manual).unwrap();
    let mut p = team.plan("串行").unwrap();
    let cancel = AtomicBool::new(false);
    p.advance(
        &cancel,
        |d| {
            assert_eq!(d.index, 0);
            Ok("old".into())
        },
        |_| Ok(()),
    )
    .unwrap();
    assert_eq!(p.nodes[1].state, State::Waiting);
    assert!(p.deliver("综合", "too early").is_err());
    let mut p: crate::flow::Plan =
        serde_json::from_slice(&serde_json::to_vec(&p).unwrap()).unwrap();
    p.deliver("审查", "checked").unwrap();
    assert!(p.deliver("审查", "duplicate").is_err());
    p.advance(
        &cancel,
        |d| {
            assert_eq!(d.index, 2);
            assert_eq!(d.upstream, "【审查】\nchecked");
            Ok("final".into())
        },
        |_| Ok(()),
    )
    .unwrap();
    assert_eq!(p.nodes[2].output, "final");
}

#[test]
fn a_single_native_session_cannot_impersonate_two_independent_reviewers() {
    let mut team = Team::default();
    let actor = Actor::Session(Agent {
        terminal: None,
        session: "one".into(),
        tab: "t".into(),
        label: "foo".into(),
        harness: "codex".into(),
        identity: "1234567890".into(),
        idle: true,
    });
    team.bind("原文", actor.clone()).unwrap();
    team.bind("复算", actor).unwrap();
    assert!(team.plan("科研").unwrap().session_ids().is_err());
}

#[test]
fn explicit_antigravity_does_not_rebind_the_team_or_pick_another_harness() {
    let mut team = Team::default();
    team.bind("实现", Actor::Manual).unwrap();
    let mut plan = team.plan("@agy").unwrap();
    let mut agent = Agent {
        terminal: None,
        session: "one".into(),
        tab: "t".into(),
        label: "foo".into(),
        harness: "codex".into(),
        identity: "1234567890".into(),
        idle: true,
    };
    assert!(plan.bind_next(agent.clone()).is_err());
    agent.harness = "antigravity".into();
    agent.idle = false;
    assert!(plan.bind_next(agent.clone()).is_err());
    agent.idle = true;
    plan.bind_next(agent).unwrap();
    assert!(plan.describe().contains("Antigravity"));
    assert_eq!(
        team.plan("单派").unwrap().nodes[0].role.actor,
        Actor::Manual
    );
}
