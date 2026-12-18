import XCTest

/// A terminal running Codex in the terminal view: Codex's TUI prints only
/// text, so the image its last turn looked at is offered as a chip over the
/// screen, and tapping it opens the picture. Needs
/// `node client/e2e/terminal-agent-images/fixture.mjs`.
final class TerminalAgentImages: XCTestCase {
  private func shot(_ app: XCUIApplication, _ name: String) {
    let attachment = XCTAttachment(screenshot: app.screenshot()); attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
  }

  func testCodexImageFromTheTerminalView() throws {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "com.nzx.panecast")
    app.launch()
    if app.buttons["以后再说"].waitForExistence(timeout: 2) { app.buttons["以后再说"].tap() }
    let pair = app.buttons["没法扫码，或者有分享密钥？点这里粘贴"]
    if pair.waitForExistence(timeout: 5) {
      pair.tap(); let field = app.secureTextFields.firstMatch
      XCTAssertTrue(field.waitForExistence(timeout: 5)); field.tap()
      field.typeText("cmux://pair?server=http%3A%2F%2F127.0.0.1%3A4484&relay=qa-agent-images&code=qa-pair-only")
      app.buttons["连接"].tap()
    }
    if app.buttons["返回"].waitForExistence(timeout: 5) { app.buttons["返回"].tap() }
    let card = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "截图查看，")).firstMatch
    XCTAssertTrue(card.waitForExistence(timeout: 20)); card.tap()
    if app.buttons["以后再说"].waitForExistence(timeout: 2) { app.buttons["以后再说"].tap() }
    XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Ran exec")).firstMatch.waitForExistence(timeout: 15), "terminal view")

    // The image Codex's last turn looked at, over the terminal.
    let chip = app.buttons["查看Codex 图片"]
    XCTAssertTrue(chip.waitForExistence(timeout: 15), "chip for Codex's image")
    shot(app, "Codex image chip in the terminal view")
    chip.tap()
    XCTAssertTrue(app.buttons["关闭图片预览"].waitForExistence(timeout: 10), "image preview")
    XCTAssertTrue(app.buttons["保存或分享图片"].waitForExistence(timeout: 10), "the picture loaded")
    XCTAssertFalse(app.buttons["重试读取图片"].exists)
    shot(app, "Codex image opened")
    app.buttons["关闭图片预览"].tap()
    XCTAssertTrue(chip.waitForExistence(timeout: 5))
  }
}
