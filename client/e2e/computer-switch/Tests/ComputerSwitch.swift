import XCTest

/// Two computers on one phone: the computer bar switches with one tap and
/// shows what waits on the other computer; the other computer's finished turn
/// raises a banner that switches to it; 最近访问 opens a terminal on the
/// other computer directly. Needs `node client/e2e/computer-switch/fixture.mjs`.
final class ComputerSwitch: XCTestCase {
  private func shot(_ app: XCUIApplication, _ name: String) {
    let attachment = XCTAttachment(screenshot: app.screenshot()); attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
  }
  private func button(_ app: XCUIApplication, beginning text: String) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
  }
  private func dismissOffer(_ app: XCUIApplication) {
    if app.buttons["以后再说"].waitForExistence(timeout: 2) { app.buttons["以后再说"].tap() }
  }
  private func fixture(_ path: String) {
    let done = expectation(description: path)
    URLSession.shared.dataTask(with: URL(string: "http://127.0.0.1:4485\(path)")!) { _, _, _ in done.fulfill() }.resume()
    wait(for: [done], timeout: 10)
  }
  private func paste(_ app: XCUIApplication, port: Int, relay: String) {
    let pair = app.buttons["没法扫码，或者有分享密钥？点这里粘贴"]
    XCTAssertTrue(pair.waitForExistence(timeout: 10), "pairing screen")
    pair.tap(); let field = app.secureTextFields.firstMatch
    XCTAssertTrue(field.waitForExistence(timeout: 5)); field.tap()
    field.typeText("cmux://pair?server=http%3A%2F%2F127.0.0.1%3A\(port)&relay=\(relay)&code=qa-pair-only")
    app.buttons["连接"].tap()
    if app.buttons["返回"].waitForExistence(timeout: 5) { app.buttons["返回"].tap() }
    dismissOffer(app)
  }
  private func screenText(_ app: XCUIApplication, _ text: String) -> XCUIElement {
    app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
  }

  func testSwitchBetweenComputers() throws {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "com.nzx.panecast")
    app.launch()
    dismissOffer(app)

    // The first computer, and one of its terminals, so 最近访问 has it.
    paste(app, port: 4486, relay: "qa-study")
    let study = button(app, beginning: "书房项目，")
    XCTAssertTrue(study.waitForExistence(timeout: 20)); study.tap()
    dismissOffer(app)
    XCTAssertTrue(screenText(app, "SCREEN_STUDY").waitForExistence(timeout: 15))
    app.buttons["返回"].tap()

    // One computer: the one-line switcher. 添加电脑 pairs the second, which becomes current.
    let switcher = button(app, beginning: "当前电脑：qa-study")
    XCTAssertTrue(switcher.waitForExistence(timeout: 5)); switcher.tap()
    // The row's label starts with its icon's name.
    let add = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "添加电脑")).firstMatch
    XCTAssertTrue(add.waitForExistence(timeout: 5)); add.tap()
    paste(app, port: 4487, relay: "qa-office")
    XCTAssertTrue(button(app, beginning: "办公室项目，").waitForExistence(timeout: 20), "second computer's list")

    // Two computers: a button each, the current one marked.
    XCTAssertTrue(button(app, beginning: "当前电脑：qa-office").waitForExistence(timeout: 5))
    let other = button(app, beginning: "qa-study，")
    XCTAssertTrue(other.waitForExistence(timeout: 10), "button for the other computer")
    XCTAssertTrue(other.waitForLabel(containing: "已连接", timeout: 15), "the other computer's connection: \(other.label)")
    // 最近访问 offers the other computer's terminal.
    let recentStudy = app.buttons["继续 qa-study 上 书房项目 的 claude"]
    XCTAssertTrue(recentStudy.waitForExistence(timeout: 5), "other computer's recent terminal")
    shot(app, "Computer bar with two computers")

    // The other computer finishes a turn: a banner names it, and its button counts it.
    fixture("/notify-study")
    let banner = button(app, beginning: "对话已完成")
    XCTAssertTrue(banner.waitForExistence(timeout: 15), "banner for the other computer")
    XCTAssertTrue(banner.label.contains("qa-study"), banner.label)
    XCTAssertTrue(other.waitForLabel(containing: "1 个新结果", timeout: 5), "count on the other computer's button: \(other.label)")
    shot(app, "Banner from the other computer")
    banner.tap()
    XCTAssertTrue(screenText(app, "SCREEN_STUDY").waitForExistence(timeout: 15), "the banner opened the other computer's terminal")
    shot(app, "Opened from the banner")
    app.buttons["返回"].tap()
    XCTAssertTrue(button(app, beginning: "当前电脑：qa-study").waitForExistence(timeout: 5), "switched to qa-study")

    // One tap back to the other computer.
    let office = button(app, beginning: "qa-office，")
    XCTAssertTrue(office.waitForExistence(timeout: 5)); office.tap()
    XCTAssertTrue(button(app, beginning: "办公室项目，").waitForExistence(timeout: 15), "back on qa-office")
    XCTAssertTrue(button(app, beginning: "当前电脑：qa-office").exists)

    // 最近访问 goes straight into the other computer's terminal.
    XCTAssertTrue(recentStudy.waitForExistence(timeout: 5)); recentStudy.tap()
    XCTAssertTrue(screenText(app, "SCREEN_STUDY").waitForExistence(timeout: 15), "recent terminal on the other computer")
    shot(app, "Opened from 最近访问")
  }
}

private extension XCUIElement {
  /// Waits for the label to contain `text` (labels of existing buttons change as their state does).
  func waitForLabel(containing text: String, timeout: TimeInterval) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
      if exists && label.contains(text) { return true }
      Thread.sleep(forTimeInterval: 0.3)
    }
    return exists && label.contains(text)
  }
}
