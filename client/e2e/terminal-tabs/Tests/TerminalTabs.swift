import XCTest

/// Many terminals in one workspace: the tab row scrolls, and switching to a
/// terminal far along it keeps the row where it is with that tab in view,
/// instead of jumping back to the first tab. Needs
/// `node client/e2e/terminal-tabs/fixture.mjs`.
final class TerminalTabs: XCTestCase {
  private func shot(_ app: XCUIApplication, _ name: String) {
    let attachment = XCTAttachment(screenshot: app.screenshot()); attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
  }
  private func tab(_ app: XCUIApplication, _ title: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND elementType != %d", title, XCUIElement.ElementType.staticText.rawValue)).firstMatch
  }
  private func onScreen(_ app: XCUIApplication, _ element: XCUIElement) -> Bool {
    let frame = element.frame, width = app.windows.firstMatch.frame.width
    return element.exists && frame.minX >= 0 && frame.maxX <= width
  }

  func testSwitchingKeepsTheTabRowInPlace() throws {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "com.nzx.panecast")
    app.launch()
    if app.buttons["以后再说"].waitForExistence(timeout: 2) { app.buttons["以后再说"].tap() }
    let pair = app.buttons["没法扫码，或者有分享密钥？点这里粘贴"]
    if pair.waitForExistence(timeout: 5) {
      pair.tap(); let field = app.secureTextFields.firstMatch
      XCTAssertTrue(field.waitForExistence(timeout: 5)); field.tap()
      field.typeText("cmux://pair?server=http%3A%2F%2F127.0.0.1%3A4483&relay=qa-tabs&code=qa-pair-only")
      app.buttons["连接"].tap()
    }
    if app.buttons["返回"].waitForExistence(timeout: 5) { app.buttons["返回"].tap() }
    let card = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "很多终端，")).firstMatch
    XCTAssertTrue(card.waitForExistence(timeout: 20)); card.tap()
    if app.buttons["以后再说"].waitForExistence(timeout: 2) { app.buttons["以后再说"].tap() }
    XCTAssertTrue(app.staticTexts["SCREEN_终端01"].waitForExistence(timeout: 15))

    // Scroll the row to its far end and switch to a terminal there.
    let first = tab(app, "终端01")
    XCTAssertTrue(first.waitForExistence(timeout: 5))
    // Drag along the row's height, right to left, a few times.
    let window = app.windows.firstMatch
    let rowY = first.frame.midY / window.frame.height
    for _ in 0..<4 {
      let start = window.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: rowY))
      start.press(forDuration: 0.05, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: rowY)))
    }
    let far = tab(app, "终端11")
    XCTAssertTrue(far.waitForExistence(timeout: 5))
    XCTAssertTrue(onScreen(app, far), "终端11 in view after scrolling: \(far.frame)")
    shot(app, "Row scrolled to the end")
    far.tap()
    XCTAssertTrue(app.staticTexts["SCREEN_终端11"].waitForExistence(timeout: 10), "switched to 终端11")
    sleep(1)
    shot(app, "After switching to 终端11")
    XCTAssertTrue(onScreen(app, tab(app, "终端11")), "the chosen tab stays in view: \(tab(app, "终端11").frame)")
    XCTAssertFalse(onScreen(app, tab(app, "终端01")), "the row did not jump back to the first tab")

    // And again, to the one beside it.
    tab(app, "终端12").tap()
    XCTAssertTrue(app.staticTexts["SCREEN_终端12"].waitForExistence(timeout: 10))
    sleep(1)
    XCTAssertTrue(onScreen(app, tab(app, "终端12")), "终端12 stays in view: \(tab(app, "终端12").frame)")

    // From the list straight into a terminal far along the row: its tab is in view at once.
    app.buttons["返回"].tap()
    let row = app.buttons["打开终端 终端09"]
    XCTAssertTrue(row.waitForExistence(timeout: 10), "terminal rows on the workspace card")
    row.tap()
    XCTAssertTrue(app.staticTexts["SCREEN_终端09"].waitForExistence(timeout: 10), "opened 终端09")
    sleep(1)
    shot(app, "Opened 终端09 from the list")
    XCTAssertTrue(onScreen(app, tab(app, "终端09")), "终端09's tab in view on arrival: \(tab(app, "终端09").frame)")
    // And from the list into the first one: the row comes back to the start.
    app.buttons["返回"].tap()
    let firstRow = app.buttons["打开终端 终端02"]
    XCTAssertTrue(firstRow.waitForExistence(timeout: 10)); firstRow.tap()
    XCTAssertTrue(app.staticTexts["SCREEN_终端02"].waitForExistence(timeout: 10))
    sleep(1)
    XCTAssertTrue(onScreen(app, tab(app, "终端02")), "终端02's tab in view on arrival: \(tab(app, "终端02").frame)")

    // The workspace list's window chips: pick the last window, and it stays in view.
    app.buttons["返回"].tap()
    let windowOne = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "窗口 1，")).firstMatch
    XCTAssertTrue(windowOne.waitForExistence(timeout: 10), "window chips")
    let chipsY = windowOne.frame.midY / window.frame.height
    for _ in 0..<4 {
      window.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: chipsY)).press(forDuration: 0.05, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: chipsY)))
    }
    let windowEight = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "窗口 8，")).firstMatch
    XCTAssertTrue(onScreen(app, windowEight), "窗口 8 in view after scrolling: \(windowEight.frame)")
    windowEight.tap()
    let windowCard = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "窗口8的工作区，")).firstMatch
    XCTAssertTrue(windowCard.waitForExistence(timeout: 10), "窗口 8's workspaces")
    sleep(1)
    shot(app, "Window 8 chosen")
    XCTAssertTrue(onScreen(app, windowEight), "窗口 8 stays in view after loading its workspaces: \(windowEight.frame)")
    XCTAssertFalse(onScreen(app, windowOne), "the window chips did not jump back to the start")
    // Into one of its terminals and back: still on 窗口 8, still in view.
    app.buttons["打开终端 ws-w8终端"].tap()
    XCTAssertTrue(app.buttons["返回"].waitForExistence(timeout: 10)); app.buttons["返回"].tap()
    XCTAssertTrue(windowCard.waitForExistence(timeout: 10))
    sleep(1)
    XCTAssertTrue(onScreen(app, windowEight), "窗口 8 in view after coming back: \(windowEight.frame)")
  }
}
