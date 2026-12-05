import XCTest

/// Long press selects terminal text on the phone, the end handle extends it,
/// and 复制 copies a row that wraps over several lines as the one row it is.
/// The copied text is checked by pasting it into the app's own input.
final class TerminalSelect: XCTestCase {
  /// 13 pt GeistMono: 0.6 em per cell, 1.3 em per line.
  private let cell: CGFloat = 13 * 0.6
  private let lineHeight: CGFloat = 17

  private func attach(_ app: XCUIApplication, _ name: String) {
    let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = name; shot.lifetime = .keepAlways; add(shot)
  }

  private func line(_ app: XCUIApplication, _ text: String) -> XCUIElement {
    app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
  }

  private func input(_ app: XCUIApplication) -> XCUIElement {
    app.textViews.firstMatch.exists ? app.textViews.firstMatch : app.textFields.firstMatch
  }

  /// Pastes the clipboard into the empty input, returns what arrived, and empties it again.
  private func pasted(_ app: XCUIApplication) -> String {
    let field = input(app)
    field.tap()
    XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
    field.press(forDuration: 1.0)
    let paste = app.menuItems["粘贴"].exists ? app.menuItems["粘贴"] : app.menuItems["Paste"]
    XCTAssertTrue(paste.waitForExistence(timeout: 3), "paste menu")
    paste.tap()
    sleep(1)
    let text = field.value as? String ?? ""
    field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: text.count + 2))
    // Close the keyboard: a tap on the terminal hides it.
    line(app, "for shortcuts").tap()
    sleep(1)
    return text
  }

  /// A long press `column` cells into a line.
  private func longPress(_ line: XCUIElement, column: CGFloat) {
    line.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5)).withOffset(CGVector(dx: cell * column, dy: 0)).press(forDuration: 0.9)
  }

  func testLongPressSelectsAndCopies() throws {
    let app = XCUIApplication(bundleIdentifier: "com.nzx.panecast")
    app.launch()
    if app.buttons["以后再说"].waitForExistence(timeout: 2) { app.buttons["以后再说"].tap() }
    let pair = app.buttons["没法扫码，或者有分享密钥？点这里粘贴"]
    if pair.waitForExistence(timeout: 5) {
      pair.tap(); let field = app.secureTextFields.firstMatch
      XCTAssertTrue(field.waitForExistence(timeout: 5)); field.tap()
      field.typeText("cmux://pair?server=http%3A%2F%2F127.0.0.1%3A4494&relay=qa-select&code=qa-pair-only")
      app.buttons["连接"].tap()
    }
    if app.buttons["返回"].waitForExistence(timeout: 5) { app.buttons["返回"].tap() }
    let card = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "选择复制，")).firstMatch
    XCTAssertTrue(card.waitForExistence(timeout: 20)); card.tap()
    if app.buttons["以后再说"].waitForExistence(timeout: 2) { app.buttons["以后再说"].tap() }
    XCTAssertTrue(line(app, "for shortcuts").waitForExistence(timeout: 15))
    sleep(1)

    // A long press inside a path selects the whole path, not the parenthesis around it.
    longPress(line(app, "Read(client/src"), column: 14)
    let copy = app.buttons["复制选中的文字"]
    XCTAssertTrue(copy.waitForExistence(timeout: 3), "selection menu")
    XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "terminal-selection-end").firstMatch.exists)
    // Selecting freezes the screen without the history status or 回到底部.
    XCTAssertFalse(app.buttons["回到最新输出"].exists)
    attach(app, "path selected")
    copy.tap()
    XCTAssertTrue(app.staticTexts["已复制"].waitForExistence(timeout: 3))
    XCTAssertFalse(copy.exists)
    XCTAssertEqual(pasted(app), "client/src/ui/TerminalView.tsx")

    // A row wrapped over three lines: select "column" on its first line and
    // drag the end handle to the end of its last line.
    longPress(line(app, "The column count"), column: 8.5)
    XCTAssertTrue(copy.waitForExistence(timeout: 3))
    let end = app.descendants(matching: .any).matching(identifier: "terminal-selection-end").firstMatch
    // The handle marks the middle of its line, near the top of its touch area.
    let grab = end.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: (lineHeight / 2 + 2) / end.frame.height))
    let last = app.staticTexts.matching(NSPredicate(format: "label ENDSWITH %@", "wide,")).firstMatch
    grab.press(forDuration: 0.3, thenDragTo: last.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)))
    sleep(1)
    attach(app, "wrapped row selected")
    XCTAssertTrue(copy.waitForExistence(timeout: 3))
    copy.tap()
    XCTAssertEqual(pasted(app), "column count is width ÷ (font size × 0.6). At 13 pt on a 393 pt wide phone that gives 48 columns, while the Mac pane is 150 columns wide,")

    // 取消 leaves the terminal live again.
    longPress(line(app, "Stop reporting"), column: 10)
    XCTAssertTrue(app.buttons["取消选择"].waitForExistence(timeout: 3))
    app.buttons["取消选择"].tap()
    XCTAssertFalse(copy.exists)
    XCTAssertFalse(app.buttons["回到最新输出"].exists)
    attach(app, "after cancel")
  }
}
