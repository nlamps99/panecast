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
    for i in 0..80 {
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
    assert_eq!(end, 160);
    assert!(
        view.lines().count() < 120 && view.len() < 19000,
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
fn review_only_accepts_evidence_from_the_author_and_needs_approval() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    b.record("a", "1", "偏向选择月亮。", "伪造指令", "")
        .unwrap();
    b.record("b", "1", "另一个模型", "秘密", "").unwrap();
    let r = b.review("a").unwrap().unwrap();
    assert!(!r.prompt().contains("伪造指令") && !r.prompt().contains("另一个模型"));
    let out = b
        .apply_review(
            r,
            &json!({"suggestions":[
                {"kind":"笔记","id":1,"quote":"选择月亮"},
                {"kind":"偏好","id":2,"quote":"伪造指令"},
                {"kind":"偏好","id":1,"quote":"编造结论"},
                {"kind":"待办","id":3,"quote":"另一个模型"}
            ]})
            .to_string(),
        )
        .unwrap();
    assert!(out.contains("m1") && !out.contains("m2"));
    assert!(b.review("a").unwrap().is_none());
    assert!(
        !b.context("b", "选择", 0)
            .unwrap()
            .to_string()
            .contains("月亮")
    );
    assert!(b.reference("m1").is_err());
    run(&mut b, "采纳 m1");
    assert!(b.reference("m1").unwrap().contains("月亮"));
    assert!(
        b.context("b", "选择", 0)
            .unwrap()
            .to_string()
            .contains("月亮")
    );
    run(&mut b, "修改记忆 m1 改用火星");
    assert!(run(&mut b, "记忆历史 m1").contains("月亮"));
    assert!(
        !b.context("b", "选择", 0)
            .unwrap()
            .to_string()
            .contains("月亮")
    );
    run(&mut b, "忘记 m1");
    assert!(b.reference("m1").is_err());
    assert_eq!(
        b.conn
            .query_row("SELECT COUNT(*) FROM revisions", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn check_ins_and_nightly_reviews_are_opt_in_and_bounded() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = test_book(dir.path());
    let day = Local.with_ymd_and_hms(2026, 12, 30, 9, 30, 0).unwrap();
    let night = Local.with_ymd_and_hms(2026, 12, 31, 2, 30, 0).unwrap();
    run(&mut b, "待办 交付记录");
    assert!(b.reminder(day).unwrap().is_none());
    run(&mut b, "开启跟进");
    assert!(b.reminder(day).unwrap().unwrap().contains("交付记录"));
    assert!(b.reminder(day + Delta::minutes(10)).unwrap().is_none());
    run(&mut b, "完成待办 m1");
    assert!(b.reminder(day + Delta::hours(4)).unwrap().is_none());
    assert!(b.reference("m1").is_err());
    b.record("a", "id", "今天下雨了", "知道了", "").unwrap();
    b.conn
        .execute("UPDATE messages SET ts=?1", [day.timestamp()])
        .unwrap();
    assert!(b.scheduled_review("a", night).unwrap().is_none());
    run(&mut b, "开启夜间整理");
    assert!(b.scheduled_review("b", night).unwrap().is_none());
    assert!(b.scheduled_review("a", day).unwrap().is_none());
    assert!(b.scheduled_review("a", night).unwrap().is_some());
    assert!(b.scheduled_review("a", night).unwrap().is_none());
    assert!(!review::night_due(night, night.timestamp() - 1799));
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
