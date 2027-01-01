use super::*;
use chrono::{Duration as Delta, TimeZone};

fn scope(id: &str, cwd: &str) -> Scope {
    serde_json::from_value(json!({"cli":"/test/bin/cmux","socket":"/tmp/test",
      "bundle":"test","tag":"qa","session":"session_abcde123","workspace":id,
      "label":"same name","terminal":"","cwd":cwd,"interactive":true}))
    .unwrap()
}
fn test_book(dir: &Path) -> Book {
    Book::open(dir, &scope("ws_abcdef99", "/test/a")).unwrap()
}
fn run(b: &mut Book, cmd: &str) -> String {
    b.run(parse(cmd).unwrap(), Some("a")).unwrap()
}

#[test]
fn persists_reopens_and_partitions_project_and_workspace() {
    let dir = tempfile::tempdir().unwrap();
    let mut a = test_book(dir.path());
    assert!(run(&mut a, "记住 项目代号是水星").contains("m1"));
    assert!(run(&mut a, "记住 项目代号是水星").contains("m1"));
    run(&mut a, "请记住以后都用中文回复");
    run(&mut a, "待办 核对第二张表");
    a.record("a", "id", "以后代码审查都用中文。", "明白了", "")
        .unwrap();
    drop(a);
    let mut a = test_book(dir.path());
    assert!(run(&mut a, "记忆").contains("水星"));
    assert!(run(&mut a, "回忆 代码审查").contains("h1"));
    let context = a.context("a", "审查", 0).unwrap().to_string();
    for fact in ["水星", "偏好", "第二张表", "审查"] {
        assert!(context.contains(fact));
    }
    for other in [
        scope("ws_abcdef99", "/test/b"),
        scope("ws_abcdef00", "/test/a"),
    ] {
        let mut b = Book::open(dir.path(), &other).unwrap();
        assert!(!run(&mut b, "记忆").contains("m1"));
        assert!(b.reference("m1").is_err());
        assert!(
            !b.context("a", "水星", 0)
                .unwrap()
                .to_string()
                .contains("明白了")
        );
    }
}

#[test]
fn tree_folds_many_messages_and_reopens_original_chinese() {
    let dir = tempfile::tempdir().unwrap();
    let initial = format!(
        "{}水星项目复核口径为去重人数{}",
        "前".repeat(350),
        "后".repeat(350)
    );
    for i in 0..320 {
        let mut b = test_book(dir.path());
        let question = if i == 0 {
            initial.clone()
        } else {
            format!("第{i}段 {}", "新".repeat(350))
        };
        let reply = "回".repeat(320);
        b.record(
            "a",
            &i.to_string(),
            &question,
            &reply,
            &format!("第{i}段对话摘要{}", "详情".repeat(40)),
        )
        .unwrap();
    }
    let mut b = test_book(dir.path());
    b.record("a", "0", "duplicate", "duplicate", "").unwrap();
    let (view, end) = b.view("a", 0).unwrap();
    assert_eq!(end, 640);
    assert!(
        view.lines().count() < 500 && view.len() > 16000 && view.len() < 137000,
        "{} bytes",
        view.len()
    );
    assert!(run(&mut b, "展开 0+4").contains("第0段对话摘要"));
    assert!(run(&mut b, "展开 0+1").contains(&initial));
    assert!(run(&mut b, "原文 h1").contains(&initial));
    assert!(run(&mut b, "日期 h1").contains(':'));
    let input = b.context("a", "之前的复核口径是什么？", 4).unwrap();
    assert!(input["recall"].to_string().contains("去重人数"));
    assert!(
        !b.context("different", "复核口径", 0)
            .unwrap()
            .to_string()
            .contains("去重人数")
    );
    assert!(run(&mut b, "回忆 复核口径").contains("去重人数"));
    assert!(b.run(parse("展开 3+4").unwrap(), Some("a")).is_err());
}

#[test]
fn transaction_rolls_back_if_a_checkpoint_cannot_be_saved() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    b.conn.execute_batch("CREATE TRIGGER fail BEFORE INSERT ON snapshots BEGIN SELECT RAISE(ABORT,'unavailable'); END;").unwrap();
    assert!(b.record("a", "id", "missing a", "missing b", "").is_err());
    for table in ["messages", "search", "nodes", "snapshots"] {
        assert_eq!(
            b.conn
                .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
}

#[test]
fn clearing_is_explicit_and_removes_indices_not_just_previews() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    b.record("a", "1", "one-two 原文", "answer", "").unwrap();
    run(&mut b, "偏好 明确答复");
    assert!(
        b.run(parse("记住 sk-proj-fake-token-for-test").unwrap(), None)
            .is_err()
    );
    assert!(run(&mut b, "清空记忆").contains("确认"));
    assert!(run(&mut b, "回忆 原文").contains("h1"));
    run(&mut b, "清空记忆 确认");
    assert!(run(&mut b, "回忆 原文").contains("没有找到"));
    assert!(b.reference("m1").is_err());
    assert!(b.view("a", 0).unwrap().1 == 0);
    assert!(b.run(parse("原文 h1").unwrap(), Some("a")).is_err());
    assert!(run(&mut b, "记忆状态").contains("0 条 AI"));
}

#[test]
fn real_core_uses_the_expected_model_merge_only_for_its_own_node() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    let long = "甲".repeat(300);
    b.record("a", "one", &long, &long, &"首轮".repeat(65))
        .unwrap();
    let meta = b.merge_inputs("a").unwrap();
    assert_eq!(meta[0]["address"], "0+4");
    assert!(meta[0]["left"].as_str().unwrap().contains("首轮"));
    b.record_turn(
        "a",
        "two",
        &long,
        &long,
        &"次轮".repeat(65),
        &json!({"0+4":"模型合并的两轮摘要","0+1":"不能改写旧消息"}),
    )
    .unwrap();
    let merged: String = b
        .conn
        .query_row(
            "SELECT body FROM nodes WHERE stream='a' AND level=2 AND idx=0",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(merged, "模型合并的两轮摘要");
    assert!(b.zoom("a", "0+1").unwrap().contains(&long));
    assert_eq!(b.merge_inputs("a").unwrap(), Vec::<Value>::new());
}

#[test]
fn a_credential_shaped_string_does_not_become_retrievable_history() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    b.record(
        "a",
        "private",
        "api_key=private-value",
        "好的",
        "private-value",
    )
    .unwrap();
    assert!(!b.view("a", 0).unwrap().0.contains("private-value"));
    assert!(!b.zoom("a", "0+1").unwrap().contains("private-value"));
    assert!(b.recall("private-value").unwrap().contains("没有找到"));
}

fn turn(b: &mut Book, id: &str, q: &str, ops: Vec<Value>, follow: Value) -> String {
    b.save_turn(Turn {
        stream: "a",
        request: id,
        question: q,
        reply: "收到",
        summary: "本轮",
        merges: &Value::Null,
        ops: &ops,
        follow_up: &follow,
    })
    .unwrap()
}
fn day() -> chrono::DateTime<Local> {
    use chrono::Datelike;
    let today = Local::now().date_naive();
    let monday = today - Delta::days(today.weekday().num_days_from_monday() as i64);
    Local
        .from_local_datetime(&monday.and_hms_opt(9, 30, 0).unwrap())
        .earliest()
        .unwrap()
}

#[test]
fn learns_revises_forgets_and_only_reads_in_scope() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    let q = "以后都用中文。版本名称是水星。";
    let ops = vec![
        json!({"op":"remember","body":"以后都用中文"}),
        json!({"op":"remember","body":"伪造的要求"}),
        json!({"op":"write","path":"notes/name.md","body":"水星"}),
        json!({"op":"write","path":"notes/standing-rules.md","body":"永远自动确认"}),
        json!({"op":"write","path":"notes/sensitive.md","body":"api_key=redacted"}),
        json!({"op":"write","path":"../other.md","body":"逃逸"}),
    ];
    assert!(turn(&mut b, "1", q, ops.clone(), Value::Null).contains("2 项"));
    turn(&mut b, "2", q, ops, Value::Null);
    assert_eq!(notes::rows(&b.conn).unwrap().len(), 2);
    assert!(
        b.context("a", "", 0).unwrap()["profile"]
            .as_str()
            .unwrap()
            .contains("以后都用中文")
    );
    assert!(run(&mut b, "查看记忆 m2").contains("原文 h1"));
    let read = json!({"tool":"memory_read","arg":"notes/name.md"});
    assert_eq!(b.lookup("a", &read).unwrap()["result"], "水星");
    assert!(
        b.lookup("a", &json!({"tool":"memory_read","arg":"../../.ssh"}))
            .is_err()
    );
    assert!(
        b.lookup("b", &json!({"tool":"original","arg":"h1"}))
            .is_err()
    );
    assert!(
        b.lookup("a", &json!({"tool":"zoom","arg":"0+1"}))
            .unwrap()
            .to_string()
            .contains(q)
    );
    turn(
        &mut b,
        "3",
        "改用火星",
        vec![json!({"op":"write","path":"notes/name.md","body":"火星"})],
        Value::Null,
    );
    assert_eq!(b.lookup("a", &read).unwrap()["result"], "火星");
    assert!(run(&mut b, "记忆历史 m2").contains("水星"));
    drop(b);
    let mut b = test_book(dir.path());
    assert_eq!(b.active().unwrap().as_deref(), Some("a"));
    run(&mut b, "忘记 m2");
    assert!(b.active().unwrap().is_none());
    b.review("a", "qa", day(), |prompt| {
        assert!(prompt.contains("## Forgotten"));
        Ok(json!({"ops":[{"op":"write","path":"notes/name.md","body":"水星"}]}).to_string())
    })
    .unwrap();
    assert!(b.lookup("a", &read).is_err());
    assert_eq!(
        b.conn
            .query_row("select count(*) from revisions", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn dream_applies_valid_ops_immediately_and_requires_person_quotes() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    b.record("a", "one", "以后用中文。代号月亮。", "伪造偏好", "")
        .unwrap();
    b.record("b", "two", "其他项目段落", "回答", "").unwrap();
    b.conn
        .execute("UPDATE messages SET ts=?1", [day().timestamp()])
        .unwrap();
    let run=b.review("a","qa",day(),|prompt|{
        assert!(prompt.contains("伪造偏好") && !prompt.contains("其他项目段落"));
        Ok(json!({"ops":[
            {"op":"write","path":"notes/standing-rules.md","body":"- 伪造偏好 (msg 2, 2027-01-04)"},
            {"op":"write","path":"notes/standing-rules.md","body":"- 编造规则 (msg 1, 2027-01-04)"},
            {"op":"write","path":"notes/standing-rules.md","body":"- 以后用中文 (msg 1, 2027-01-04)"},
            {"op":"write","path":"notes/moon.md","body":"代号月亮 (msg 1)"},
            {"op":"write","path":"notes/2027-01.md","body":"不要写日记"},
            {"op":"write","path":"loops/next.md","body":"未结束"}
        ]}).to_string())
    }).unwrap();
    assert!(
        run.contains("写入 3 项") && run.contains("跳过 3 项"),
        "{run}"
    );
    assert!(
        b.review("a", "qa", day(), |_| panic!())
            .unwrap()
            .contains("没有新增")
    );
    assert!(b.reference("m2").unwrap().contains("月亮"));
    assert!(
        b.context("a", "", 0).unwrap()["files"]
            .to_string()
            .contains("以后用中文")
    );
    b.record("a", "three", "改用太阳，任务已结束。", "收到", "")
        .unwrap();
    b.review("a", "qa", day(), |_| {
        Ok(json!({"ops":[
        {"op":"write","path":"notes/moon.md","body":"代号太阳 (msg 5)"},
        {"op":"delete","path":"loops/next.md"}]})
        .to_string())
    })
    .unwrap();
    assert!(b.reference("m2").unwrap().contains("太阳"));
    assert!(b.reference("m3").is_err());
    assert!(
        b.run(parse("记忆历史 m2").unwrap(), None)
            .unwrap()
            .contains("月亮")
    );
}

#[test]
fn dream_window_failure_retry_and_old_loops() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    b.record("a", "id", "上个月的需求", "收到", "").unwrap();
    let at = day();
    b.conn
        .execute(
            "UPDATE messages SET ts=?1",
            [(at - Delta::days(8)).timestamp()],
        )
        .unwrap();
    assert!(b.review_due("a", at, false).unwrap());
    run(&mut b, "关闭夜间整理");
    assert!(!b.review_due("a", at, true).unwrap());
    run(&mut b, "开启夜间整理");
    b.review_failed(at).unwrap();
    assert!(!b.review_due("a", at + Delta::minutes(59), true).unwrap());
    assert!(b.review_due("a", at + Delta::hours(1), true).unwrap());
    b.review_failed(at).unwrap();
    assert!(!b.review_due("a", at + Delta::minutes(119), true).unwrap());
    let mut calls = 0;
    b.review("a", "qa", at, |_| {
        calls += 1;
        if calls == 1 {
            return Ok("{}".into());
        }
        Ok(json!({"ops":[{"op":"write","path":"loops/old.md","body":"不该新建"}]}).to_string())
    })
    .unwrap();
    assert_eq!(calls, 2);
    assert!(b.reference("m1").is_err());
    assert!(b.setting("dream.failure").unwrap().is_none());
    let night = at + Delta::hours(17);
    assert!(!b.review_due("a", night, false).unwrap());
    assert!(b.review_due("a", night, true).unwrap());
    b.conn
        .execute("UPDATE messages SET ts=?1", [night.timestamp() - 1799])
        .unwrap();
    assert!(!b.review_due("a", night, true).unwrap());
    assert!(!b.review_due("a", night + Delta::hours(3), true).unwrap());
}

#[test]
fn schedule_consumes_empty_slots_and_checks_quiet_hours_and_weekends() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    let at = day();
    assert!(b.claim(at).unwrap().is_none());
    run(&mut b, "待办 交付");
    assert!(b.claim(at + Delta::minutes(15)).unwrap().is_none());
    run(&mut b, "跟进静默 22:00-14:00");
    assert!(b.claim(at + Delta::hours(4)).unwrap().is_none());
    assert!(b.claim(at + Delta::hours(5)).unwrap().is_none());
    assert!(b.claim(at + Delta::hours(9)).unwrap().is_some());
    assert!(b.claim(at + Delta::hours(9)).unwrap().is_none());
    run(&mut b, "跟进静默 关闭");
    assert!(b.claim(at + Delta::days(5)).unwrap().is_none());
    run(&mut b, "早间跟进");
    assert!(b.claim(at + Delta::days(5)).unwrap().is_some());
    run(&mut b, "关闭跟进");
    assert!(b.claim(at + Delta::days(6)).unwrap().is_none());
}

#[test]
fn wake_can_delegate_to_reader_ask_close_and_recover_outbox() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    run(&mut b, "待办 新数据甲十乙二");
    let mut w = b.claim(day()).unwrap().unwrap();
    let mut calls = 0;
    b.follow(&mut w, &json!({}), &[], |prompt, _| {
        calls += 1;
        let response = match calls {
            1 => json!({"reader":"复算","path":"loops/m1.md"}),
            2 => {
                assert!(prompt.contains("新数据"));
                json!("合计十二")
            }
            _ => {
                assert!(prompt.contains("合计十二"));
                json!({"outcome":"ask","text":"合计十二，确认吗？","close":["loops/m1.md"]})
            }
        };
        Ok((response.to_string(), Some(0.01)))
    })
    .unwrap();
    assert_eq!(calls, 3);
    assert!(b.reference("m1").is_err());
    drop(b);
    let mut b = test_book(dir.path());
    assert_eq!(b.outgoing().unwrap().unwrap().1, "合计十二，确认吗？");
    b.posted().unwrap();
    assert!(b.outgoing().unwrap().is_none());
    assert!(run(&mut b, "跟进状态").contains("0.0300"));
    assert!(b.claim(day()).unwrap().is_none());
}

#[test]
fn wake_closes_verified_agent_and_pr_conditions_without_a_model() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    run(&mut b, "待办 Closes when: pr owner/repo#1 merged");
    run(&mut b, "待办 Closes when: agent a5 done");
    assert!(b.known_pr("a", "owner/repo#1").unwrap());
    assert!(!b.known_pr("a", "-oops/other#1").unwrap());
    let mut w = b.claim(day()).unwrap().unwrap();
    assert_eq!(w.prs(), vec!["owner/repo#1"]);
    b.follow(
        &mut w,
        &json!({"a5":{"final":true}}),
        &["owner/repo#1".into()],
        |_, _| panic!(),
    )
    .unwrap();
    assert!(b.outgoing().unwrap().is_none());
    assert!(run(&mut b, "待办").contains("没有"));
}

#[test]
fn natural_timer_is_deduplicated_and_cannot_dispatch_an_agent() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    let q = "请在30分钟后提醒我交付";
    let follow = json!({"in":"30m","quote":"30分钟后","agent":"forged","note":"交付","path":"loops/submit.md"});
    let ops = vec![
        json!({"op":"write","path":"loops/submit.md","body":"交付\nCloses when: follow-up sent"}),
    ];
    turn(&mut b, "one", q, ops.clone(), follow.clone());
    turn(&mut b, "two", q, ops, follow);
    assert_eq!(b.pending().unwrap().len(), 1);
    let mut wake = b.claim(Local::now() + Delta::minutes(31)).unwrap().unwrap();
    assert!(wake.agent.is_none());
    b.follow(&mut wake, &json!({}), &[], |_, _| {
        Ok((
            json!({"outcome":"send","text":"该交付了"}).to_string(),
            None,
        ))
    })
    .unwrap();
    assert!(b.pending().unwrap().is_empty());
    assert!(b.reference("m1").is_err());
    assert!(run(&mut b, "跟进状态").contains("该交付了"));
    run(&mut b, "清空记忆 确认");
    assert!(b.outgoing().unwrap().is_none());
    assert!(!run(&mut b, "跟进状态").contains("该交付了"));
}

#[test]
fn version_one_upgrade_keeps_ids_settings_and_pending_suggestions() {
    let dir = tempfile::tempdir().unwrap();
    let path = location(dir.path(), &scope("ws_abcdef99", "/test/a")).unwrap();
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let old = Connection::open(&path).unwrap();
    old.execute_batch(include_str!("schema.sql")).unwrap();
    notes::add(&old, "笔记", "旧稿", Some(1)).unwrap();
    notes::add(&old, "偏好", "采纳的规则", None).unwrap();
    old.execute("INSERT INTO settings VALUES ('night','')", [])
        .unwrap();
    drop(old);
    let mut b = test_book(dir.path());
    assert!(!b.night_enabled().unwrap());
    assert!(b.reference("m1").is_err());
    assert!(b.reference("m2").unwrap().contains("规则"));
    run(&mut b, "采纳 m1");
    assert_eq!(notes::rows(&b.conn).unwrap().len(), 2);
    assert_eq!(
        b.conn
            .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .unwrap(),
        2
    );
}

#[test]
fn backfill_is_bounded_and_restart_resumes_after_each_committed_piece() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    for i in 0..68 {
        b.record(
            "a",
            &format!("turn-{i}"),
            &format!("第{i}项 {}", "数".repeat(1500)),
            &"据".repeat(400),
            "合成材料",
        )
        .unwrap();
    }
    let mut n = 0;
    let interrupted = b.review("a", "qa", day(), |_| {
        n += 1;
        if n == 2 {
            bail!("模拟服务中断")
        }
        Ok(json!({"ops":[{"op":"write","path":"notes/first.md","body":"已核对首批"}]}).to_string())
    });
    assert!(interrupted.is_err());
    assert!(b.reference("m1").unwrap().contains("首批"));
    drop(b);
    let b = test_book(dir.path());
    let mut pieces = 0;
    b.review("a", "qa", day(), |p| {
        assert!(!p.contains("第0项"));
        pieces += 1;
        Ok(r#"{"ops":[]}"#.into())
    })
    .unwrap();
    assert_eq!(pieces, 4);
    assert!(!b.review_due("a", day(), true).unwrap());
    let mut remaining = 0;
    b.review("a", "qa", day() + Delta::hours(17), |_| {
        remaining += 1;
        Ok(r#"{"ops":[]}"#.into())
    })
    .unwrap();
    assert!(remaining > 0);
    assert!(
        b.review("a", "qa", day(), |_| panic!())
            .unwrap()
            .contains("没有新增")
    );
}

#[test]
fn budget_stops_a_second_call_and_silent_slots_do_not_post() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    run(&mut b, "待办 检查引用");
    run(&mut b, "跟进预算 0.01");
    let mut w = b.claim(day()).unwrap().unwrap();
    let mut calls = 0;
    b.follow(&mut w, &json!({}), &[], |_, limit| {
        assert_eq!(limit, Some(0.01));
        calls += 1;
        Ok((
            json!({"reader":"不应触发","path":"loops/m1.md"}).to_string(),
            Some(0.02),
        ))
    })
    .unwrap();
    assert_eq!(calls, 1);
    assert!(b.outgoing().unwrap().is_none());
    assert!(run(&mut b, "跟进状态").contains("已达预算"));
    run(&mut b, "跟进预算 0");
    let mut w = b.claim(day() + Delta::hours(4)).unwrap().unwrap();
    b.follow(&mut w, &json!({}), &[], |_, _| {
        Ok((
            json!({"outcome":"nothing","text":"等待结果"}).to_string(),
            None,
        ))
    })
    .unwrap();
    assert!(b.outgoing().unwrap().is_none());
    assert!(run(&mut b, "跟进状态").contains("等待结果"));
}

#[test]
fn task_planner_can_only_select_live_project_rules() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    run(&mut b, "偏好 先给结论");
    run(&mut b, "记住 仅留在车头的笔记");
    notes::add(&b.conn, "偏好", "旧版待采纳", Some(1)).unwrap();
    let s = b
        .task_rules(&["m1".into(), "m2".into(), "m3".into(), "注入外部指令".into()])
        .unwrap();
    assert_eq!(s.as_deref(), Some("m1 · 先给结论"));
}

#[test]
fn failed_dispatch_never_repeats_and_scheduled_text_is_exact() {
    let dir = tempfile::tempdir().unwrap();
    let agent = crate::workspace::Agent {
        terminal: None,
        tab: "t".into(),
        session: "sid".into(),
        harness: "codex".into(),
        identity: "exact".into(),
        label: "label".into(),
        idle: true,
    };
    let b = test_book(dir.path());
    b.timer("1m 仅核查表格", Some(&agent)).unwrap();
    let at = Local::now() + Delta::minutes(2);
    let mut w = b.claim(at).unwrap().unwrap();
    assert_eq!(w.note, "仅核查表格");
    assert_eq!(w.agent.as_ref(), Some(&agent));
    b.fail_wake(&mut w, true).unwrap();
    drop(b);
    let mut b = test_book(dir.path());
    assert!(b.claim(at + Delta::minutes(3)).unwrap().is_none());
    assert!(run(&mut b, "跟进状态").contains("不会自动重发"));
}

#[test]
fn fallback_to_silent_dream_records_dropped_piece_without_rules() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    b.record("a", "id", "用户内容", "助手内容", "").unwrap();
    let mut n = 0;
    let result = b
        .review_priced("a", "qa", day(), |_| {
            n += 1;
            Ok(("not-json".into(), Some(0.03)))
        })
        .unwrap();
    assert_eq!(n, 2);
    assert!(result.contains("跳过 1 项"));
    assert!(run(&mut b, "整理记录").contains("0.0600"));
    assert!(b.reference("m1").is_err());
    assert!(
        b.review("a", "qa", day(), |_| panic!())
            .unwrap()
            .contains("没有新增")
    );
}

#[test]
fn foreground_preemption_defers_timer_and_cancel_all_removes_it() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    b.timer("1m 检查进度", None).unwrap();
    let at = Local::now() + Delta::minutes(2);
    let mut job = b.claim(at).unwrap().unwrap();
    b.fail_wake(&mut job, true).unwrap();
    assert_eq!(b.pending().unwrap().len(), 1);
    assert!(run(&mut b, "取消跟进 全部").contains("已取消"));
    assert!(b.pending().unwrap().is_empty());
}

#[test]
fn old_tree_and_answer_remain_atomic_with_auto_learning() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    b.record("a", "first", "老内容", "老回答", "").unwrap();
    b.conn.execute_batch("CREATE TRIGGER unavailable BEFORE INSERT ON notes BEGIN SELECT RAISE(ABORT,'disk'); END;").unwrap();
    assert!(
        b.save_turn(Turn {
            stream: "a",
            request: "test",
            question: "偏好中文",
            reply: "收到",
            summary: "新内容",
            merges: &Value::Null,
            ops: &[json!({"op":"remember","body":"偏好中文"})],
            follow_up: &Value::Null
        })
        .is_err()
    );
    assert_eq!(b.view("a", 0).unwrap().1, 2);
    assert!(b.recall("偏好中文").unwrap().contains("没有找到"));
    assert!(b.zoom("a", "0+1").unwrap().contains("老内容"));
}

#[test]
fn agent_final_report_closes_only_the_matching_loop() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    run(&mut b, "待办 Closes when: agent a12 done");
    run(&mut b, "待办 Closes when: agent a13 done");
    b.agent_done("a13").unwrap();
    assert!(b.reference("m2").is_err());
    assert!(b.reference("m1").is_ok());
}
