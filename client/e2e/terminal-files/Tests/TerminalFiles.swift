import XCTest

/// The phone browses the folder the terminal is in and pulls a file: the file
/// downloads from its link and opens in Quick Look. A small text file opens in
/// place first, and a file's link can be copied.
final class TerminalFiles: XCTestCase {
  private func attach(_ app: XCUIApplication, _ name: String) {
    let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = name; shot.lifetime = .keepAlways; add(shot)
  }

  private func button(_ app: XCUIApplication, beginning text: String) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
  }

  func testBrowseAndPullFiles() throws {
    let app = XCUIApplication(bundleIdentifier: "com.nzx.panecast")
    app.launch()
    if app.buttons["以后再说"].waitForExistence(timeout: 2) { app.buttons["以后再说"].tap() }
    let pair = app.buttons["没法扫码，或者有分享密钥？点这里粘贴"]
    if pair.waitForExistence(timeout: 5) {
      pair.tap(); let field = app.secureTextFields.firstMatch
      XCTAssertTrue(field.waitForExistence(timeout: 5)); field.tap()
      field.typeText("cmux://pair?server=http%3A%2F%2F127.0.0.1%3A4495&relay=qa-files&code=qa-pair-only")
      app.buttons["连接"].tap()
    }
    if app.buttons["返回"].waitForExistence(timeout: 5) { app.buttons["返回"].tap() }
    let card = button(app, beginning: "取回文件，")
    XCTAssertTrue(card.waitForExistence(timeout: 20)); card.tap()
    if app.buttons["以后再说"].waitForExistence(timeout: 2) { app.buttons["以后再说"].tap() }
    XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "for shortcuts")).firstMatch.waitForExistence(timeout: 15))

    // ⋯ → 项目文件与 Git 改动 opens the terminal's folder.
    app.buttons["更多：文件、搜索复制、折行、字号"].tap()
    let row = button(app, beginning: "项目文件与 Git 改动")
    XCTAssertTrue(row.waitForExistence(timeout: 3)); row.tap()
    let pdf = app.buttons["取回 报告 (终稿).pdf"]
    XCTAssertTrue(pdf.waitForExistence(timeout: 10), "root listing")
    XCTAssertTrue(app.staticTexts["/Users/qa/report"].exists)
    attach(app, "terminal folder")

    // Into a folder and back through the path bar.
    app.buttons["打开文件夹 out"].tap()
    XCTAssertTrue(app.buttons["取回 图表.png"].waitForExistence(timeout: 5))
    XCTAssertFalse(pdf.exists)
    app.buttons["打开 终端目录"].tap()
    XCTAssertTrue(pdf.waitForExistence(timeout: 5))

    // A small text file opens in place.
    app.buttons["取回 notes.md"].tap()
    XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "导出 PDF")).firstMatch.waitForExistence(timeout: 5))
    attach(app, "text preview")
    app.buttons["返回文件列表"].tap()

    // Copying a link says so.
    app.buttons["复制 notes.md 的下载链接"].tap()
    XCTAssertTrue(button(app, beginning: "已复制 notes.md 的下载链接").waitForExistence(timeout: 5))

    // Pulling the PDF downloads it and shows it in Quick Look.
    XCTAssertTrue(pdf.waitForExistence(timeout: 3))
    pdf.tap()
    XCTAssertTrue(app.otherElements["QLPreviewControllerView"].waitForExistence(timeout: 20), "Quick Look")
    XCTAssertTrue(app.navigationBars["报告 (终稿)"].waitForExistence(timeout: 5), "file name in Quick Look")
    XCTAssertTrue(app.buttons["QLOverlayDefaultActionButtonAccessibilityIdentifier"].waitForExistence(timeout: 5), "Quick Look's share button")
    sleep(1)
    attach(app, "quick look")
    app.buttons["QLOverlayDoneButtonAccessibilityIdentifier"].tap()
    XCTAssertTrue(button(app, beginning: "已取回 报告 (终稿).pdf").waitForExistence(timeout: 5), "pulled message")
    attach(app, "after pull")
  }
}
