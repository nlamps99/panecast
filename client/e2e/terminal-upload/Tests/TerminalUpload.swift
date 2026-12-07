import XCTest

/// The phone sends a file that isn't a photo: 📎 → 选择文件 opens the system's
/// document picker, the file in 「我的 iPhone」 goes to the computer in chunks,
/// the computer finds it byte for byte the same, and its path lands in the
/// input box.
final class TerminalUpload: XCTestCase {
  private func attach(_ app: XCUIApplication, _ name: String) {
    let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = name; shot.lifetime = .keepAlways; add(shot)
  }

  private func button(_ app: XCUIApplication, beginning text: String) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
  }

  /// The first element of any kind whose label is one of `labels` (the simulator may run in Chinese or English).
  private func any(_ app: XCUIApplication, _ labels: [String]) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", labels)).firstMatch
  }

  func testSendAnyFileFromFiles() throws {
    let app = XCUIApplication(bundleIdentifier: "com.nzx.panecast")
    app.launch()
    if app.buttons["以后再说"].waitForExistence(timeout: 2) { app.buttons["以后再说"].tap() }
    let pair = app.buttons["没法扫码，或者有分享密钥？点这里粘贴"]
    if pair.waitForExistence(timeout: 5) {
      pair.tap(); let field = app.secureTextFields.firstMatch
      XCTAssertTrue(field.waitForExistence(timeout: 5)); field.tap()
      field.typeText("cmux://pair?server=http%3A%2F%2F127.0.0.1%3A4490&relay=qa-upload&code=qa-pair-only")
      app.buttons["连接"].tap()
    }
    if app.buttons["返回"].waitForExistence(timeout: 5) { app.buttons["返回"].tap() }
    let card = button(app, beginning: "上传文件，")
    XCTAssertTrue(card.waitForExistence(timeout: 20)); card.tap()
    if app.buttons["以后再说"].waitForExistence(timeout: 2) { app.buttons["以后再说"].tap() }
    XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "for shortcuts")).firstMatch.waitForExistence(timeout: 15))

    // 📎 offers photos, the camera and any file.
    let attachButton = app.buttons["发送图片或文件到电脑"]
    XCTAssertTrue(attachButton.waitForExistence(timeout: 5)); attachButton.tap()
    XCTAssertTrue(app.buttons["从相册选择"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.buttons["拍照"].exists)
    attach(app, "attach menu")
    app.buttons["选择文件"].tap()

    // The system picker: 浏览 → 我的 iPhone → the file.
    let browse = any(app, ["浏览", "Browse"])
    XCTAssertTrue(browse.waitForExistence(timeout: 15), "document picker")
    sleep(1)
    attach(app, "document picker")
    let file = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "上传测试")).firstMatch
    if !file.waitForExistence(timeout: 3) {
      browse.tap()
      let local = any(app, ["我的 iPhone", "On My iPhone"])
      if !local.waitForExistence(timeout: 5) {
        // Already inside a folder: back out to the locations list.
        browse.tap()
      }
      XCTAssertTrue(local.waitForExistence(timeout: 5), "On My iPhone")
      local.tap()
    }
    XCTAssertTrue(file.waitForExistence(timeout: 10), "the file in On My iPhone")
    attach(app, "file listed")
    file.tap()
    // With several allowed, the picker may wait for 打开.
    let open = any(app, ["打开", "Open"])
    if open.waitForExistence(timeout: 2), open.isHittable { open.tap() }

    // The computer received it whole, and its path is in the input box.
    let verdict = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "收到 上传测试.bin")).firstMatch
    XCTAssertTrue(verdict.waitForExistence(timeout: 60), "upload reached the computer")
    XCTAssertTrue(verdict.label.contains("内容一致"), verdict.label)
    let field = app.textViews.firstMatch.exists ? app.textViews.firstMatch : app.textFields.firstMatch
    XCTAssertTrue(field.waitForExistence(timeout: 5))
    let text = field.value as? String ?? ""
    XCTAssertTrue(text.contains("上传测试.bin"), "input box: \(text)")
    XCTAssertTrue(text.contains("/uploads/"), "input box: \(text)")
    attach(app, "uploaded")
  }
}
