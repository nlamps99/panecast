import XCTest

final class TerminalChat: XCTestCase {
  func testQuestionsMultilineAndInternalMessages() throws {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "com.nzx.panecast")
    let control: (String) -> XCUIElement = { app.descendants(matching: .any).matching(identifier: $0).firstMatch }
    app.launch()
    if app.buttons["以后再说"].waitForExistence(timeout: 2) { app.buttons["以后再说"].tap() }
    let pair = app.buttons["没法扫码，或者有分享密钥？点这里粘贴"]
    if pair.waitForExistence(timeout: 3) {
      pair.tap(); let input = app.secureTextFields.firstMatch
      XCTAssertTrue(input.waitForExistence(timeout: 5)); input.tap()
      input.typeText("cmux://pair?server=http%3A%2F%2F127.0.0.1%3A4493&relay=qa-chat&code=qa-pair-only")
      app.buttons["连接"].tap()
    }
    if app.buttons["返回"].exists { app.buttons["返回"].tap() }
    let workspace = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "终端对话测试，")).firstMatch
    XCTAssertTrue(workspace.waitForExistence(timeout: 20)); workspace.tap()
    if app.buttons["以后再说"].waitForExistence(timeout: 2) { app.buttons["以后再说"].tap() }
    if control("第一个终端").exists { control("第一个终端").tap() }
    control("对话模式").tap()
    XCTAssertTrue(app.staticTexts["CHAT_0_ANSWER_89"].firstMatch.waitForExistence(timeout: 15))
    XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "INTERNAL_AGENT_INPUT")).firstMatch.exists)
    XCTAssertFalse(app.staticTexts["CHILD_AGENT_INPUT"].firstMatch.exists)
    let composer = app.textViews.firstMatch
    composer.tap(); composer.typeText("QUESTION_TEST"); app.buttons["发送消息到当前终端"].tap()
    XCTAssertTrue(app.staticTexts["等待你的回答"].firstMatch.waitForExistence(timeout: 10))
    let choice = app.buttons["选择 Production"]
    XCTAssertTrue(choice.waitForExistence(timeout: 5)); choice.tap()
    let selected = NSPredicate(format: "selected == true")
    expectation(for: selected, evaluatedWith: choice); waitForExpectations(timeout: 10)
    XCTAssertFalse(app.staticTexts["CHAT_REPLY_0: DECISION_PRODUCTION"].firstMatch.exists)
    app.buttons["确认当前选择"].tap()
    XCTAssertTrue(app.staticTexts["CHAT_REPLY_0: DECISION_PRODUCTION"].firstMatch.waitForExistence(timeout: 15))
    XCTAssertFalse(app.staticTexts["等待你的回答"].firstMatch.exists)
    composer.tap(); composer.typeText("first line\nsecond line")
    XCTAssertFalse(app.staticTexts["CHAT_REPLY_0: first line"].firstMatch.exists)
    app.buttons["发送消息到当前终端"].tap()
    XCTAssertTrue(app.staticTexts["CHAT_REPLY_0: first line\nsecond line"].firstMatch.waitForExistence(timeout: 15))
    let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = "Answered question and multiline chat"; shot.lifetime = .keepAlways; add(shot)
  }

  func testChatFoldsToolsSendsToSelectedTerminalAndScrollsContinuously() throws {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "com.nzx.panecast")
    let control: (String) -> XCUIElement = { app.descendants(matching: .any).matching(identifier: $0).firstMatch }
    app.launch()
    if app.buttons["以后再说"].waitForExistence(timeout: 2) { app.buttons["以后再说"].tap() }
    let pair = app.buttons["没法扫码，或者有分享密钥？点这里粘贴"]
    if pair.waitForExistence(timeout: 3) {
      pair.tap(); let input = app.secureTextFields.firstMatch
      XCTAssertTrue(input.waitForExistence(timeout: 5)); input.tap()
      input.typeText("cmux://pair?server=http%3A%2F%2F127.0.0.1%3A4493&relay=qa-chat&code=qa-pair-only")
      app.buttons["连接"].tap()
    }
    if app.buttons["返回"].exists { app.buttons["返回"].tap() }
    let workspace = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "终端对话测试，")).firstMatch
    XCTAssertTrue(workspace.waitForExistence(timeout: 20)); workspace.tap()
    if app.buttons["以后再说"].waitForExistence(timeout: 2) { app.buttons["以后再说"].tap() }
    control("对话模式").tap()
    XCTAssertTrue(app.staticTexts["CHAT_0_ANSWER_89"].firstMatch.waitForExistence(timeout: 15))
    XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "CHAT_TOOL_OUTPUT_")).firstMatch.exists)
    let tools = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND identifier CONTAINS %@", "展开工具调用", "turn-89:user")).firstMatch
    XCTAssertTrue(tools.waitForExistence(timeout: 5)); tools.tap()
    XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "CHAT_TOOL_OUTPUT_0_89")).firstMatch.waitForExistence(timeout: 5))
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND identifier CONTAINS %@", "收起工具调用", "turn-89:user")).firstMatch.tap()
    XCTAssertTrue(app.staticTexts["CHAT_0_ANSWER_89"].firstMatch.exists)
    let collapsed = XCTAttachment(screenshot: app.screenshot()); collapsed.name = "Chat tools collapsed"; collapsed.lifetime = .keepAlways; add(collapsed)
    let composer = app.textViews.firstMatch
    XCTAssertTrue(composer.waitForExistence(timeout: 5)); composer.tap(); composer.typeText("phone chat message")
    app.buttons["发送消息到当前终端"].tap()
    XCTAssertTrue(app.staticTexts["CHAT_REPLY_0: phone chat message"].firstMatch.waitForExistence(timeout: 15))
    app.otherElements["terminal-chat-messages"].firstMatch.swipeDown()
    if control("第二个终端").waitForExistence(timeout: 5) { control("第二个终端").tap() }
    else { control("终端模式").tap(); control("第二个终端").tap() }
    // 对话/终端 is each terminal's own: one never switched shows the default, the terminal.
    if !control("对话模式").isSelected { control("对话模式").tap() }
    XCTAssertTrue(app.staticTexts["CHAT_1_ANSWER_89"].firstMatch.waitForExistence(timeout: 15))
    XCTAssertFalse(app.staticTexts["CHAT_REPLY_0: phone chat message"].firstMatch.exists)
    composer.tap(); composer.typeText("second terminal message"); app.buttons["发送消息到当前终端"].tap()
    XCTAssertTrue(app.staticTexts["CHAT_REPLY_1: second terminal message"].firstMatch.waitForExistence(timeout: 15))
    let list = app.otherElements["terminal-chat-messages"].firstMatch
    for _ in 0..<60 { list.swipeDown(); if app.staticTexts["CHAT_1_ANSWER_0"].firstMatch.exists { break } }
    XCTAssertTrue(app.staticTexts["CHAT_1_ANSWER_0"].firstMatch.waitForExistence(timeout: 10))
    let history = XCTAttachment(screenshot: app.screenshot()); history.name = "Chat continuous history"; history.lifetime = .keepAlways; add(history)
    app.terminate(); app.launch()
    let reopen = app.buttons["打开终端 第二个终端"]
    if reopen.waitForExistence(timeout: 5) { reopen.tap() }
    XCTAssertTrue(control("对话模式").waitForExistence(timeout: 10))
    XCTAssertTrue(control("对话模式").isSelected)
    control("终端模式").tap()
    XCTAssertTrue(app.staticTexts["SHELL_SCREEN_1"].firstMatch.waitForExistence(timeout: 10))
  }
}
