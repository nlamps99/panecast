import XCTest

/// Settings → 外观: themes switch the whole app (it reloads and reconnects),
/// and the terminal's colours change live. Screenshots of each step are kept
/// for a look at the light themes with Claude Code's dark-terminal colours.
final class AppearanceThemes: XCTestCase {
  private func shot(_ app: XCUIApplication, _ name: String) {
    let a = XCTAttachment(screenshot: app.screenshot()); a.name = name; a.lifetime = .keepAlways; add(a)
  }
  private func begins(_ app: XCUIApplication, _ text: String) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
  }
  /// Theme cards are radios, which iOS may not list as buttons.
  private func themeCard(_ app: XCUIApplication, _ name: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "主题：\(name)，")).firstMatch
  }
  private func tab(_ app: XCUIApplication, _ label: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND elementType == %d", label, XCUIElement.ElementType.other.rawValue)).firstMatch
  }
  private func terminalShown(_ app: XCUIApplication, timeout: TimeInterval = 20) -> Bool {
    app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "for shortcuts")).firstMatch.waitForExistence(timeout: timeout)
  }
  private func openTerminal(_ app: XCUIApplication) {
    if app.buttons["返回设置"].exists { app.buttons["返回设置"].tap() }
    if terminalShown(app, timeout: 2) { return }
    if tab(app, "工作区").exists { tab(app, "工作区").tap() }
    let card = begins(app, "外观测试，")
    XCTAssertTrue(card.waitForExistence(timeout: 20)); card.tap()
    XCTAssertTrue(terminalShown(app))
  }
  private func openAppearance(_ app: XCUIApplication) {
    if app.buttons["返回"].exists { app.buttons["返回"].tap() }
    XCTAssertTrue(tab(app, "设置").waitForExistence(timeout: 10)); tab(app, "设置").tap()
    let row = begins(app, "主题「")
    XCTAssertTrue(row.waitForExistence(timeout: 10)); row.tap()
    XCTAssertTrue(app.staticTexts["外观"].waitForExistence(timeout: 5))
  }
  private func chooseTheme(_ app: XCUIApplication, _ name: String) {
    let card = themeCard(app, name)
    XCTAssertTrue(card.waitForExistence(timeout: 5)); card.tap()
    // The app reloads: the screen it comes back to has a tab bar or the terminal.
    sleep(3)
    XCTAssertTrue(tab(app, "设置").waitForExistence(timeout: 20) || terminalShown(app, timeout: 5), "app back after the reload")
  }

  func testThemesAndTerminalColours() throws {
    let app = XCUIApplication(bundleIdentifier: "com.nzx.panecast")
    app.launch()
    if app.buttons["以后再说"].waitForExistence(timeout: 2) { app.buttons["以后再说"].tap() }
    let pair = app.buttons["没法扫码，或者有分享密钥？点这里粘贴"]
    if pair.waitForExistence(timeout: 5) {
      pair.tap(); let field = app.secureTextFields.firstMatch
      XCTAssertTrue(field.waitForExistence(timeout: 5)); field.tap()
      field.typeText("cmux://pair?server=http%3A%2F%2F127.0.0.1%3A4497&relay=qa-appearance&code=qa-pair-only")
      app.buttons["连接"].tap()
    }
    if app.buttons["返回"].waitForExistence(timeout: 5) { app.buttons["返回"].tap() }
    openTerminal(app)
    if app.buttons["以后再说"].waitForExistence(timeout: 2) { app.buttons["以后再说"].tap() }
    sleep(1)
    shot(app, "1 night terminal")

    openAppearance(app)
    XCTAssertTrue(themeCard(app, "夜蓝").isSelected)
    shot(app, "2 appearance page")

    for name in ["浅色", "暖纸", "豆沙绿", "纯黑", "暗紫"] {
      chooseTheme(app, name)
      openTerminal(app)
      sleep(1)
      shot(app, "3 \(name) terminal")
      openAppearance(app)
      XCTAssertTrue(themeCard(app, name).isSelected, "\(name) in use after the reload")
      shot(app, "4 \(name) settings")
    }

    // Terminal colours change live, without a reload.
    let wide = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "行距：宽松")).firstMatch
    XCTAssertTrue(wide.waitForExistence(timeout: 3)); wide.tap()
    let white = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "背景：#ffffff")).firstMatch
    XCTAssertTrue(white.waitForExistence(timeout: 3))
    for _ in 0..<4 where !white.isHittable { app.swipeUp() }
    white.tap()
    XCTAssertTrue(app.staticTexts["#ffffff"].waitForExistence(timeout: 3), "the background row shows the chosen colour")
    sleep(1)
    shot(app, "5 custom background in the preview")
    openTerminal(app)
    sleep(1)
    shot(app, "6 custom background in the terminal")

    // Back to the default for the next run.
    openAppearance(app)
    let reset = app.buttons["恢复终端和对话的默认外观"]
    if reset.exists { reset.tap() }
    chooseTheme(app, "夜蓝")
  }
}
