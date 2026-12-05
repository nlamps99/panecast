# Selecting and copying terminal text on the phone

Run `node client/e2e/terminal-select/fixture.mjs` (loopback broker on 4494). It
shows a Claude Code screen whose long rows wrap on the phone: a tool call with
a path, an English row and a Chinese row that each take several lines, and a
`git log` output. Nothing reaches a real computer or model.

Generate this XcodeGen project under a canonical `/private/tmp/` path and run
`PanecastSelectUITests` on a dedicated iPhone simulator with the current app
installed and no saved pairing.

The test long-presses inside the path and checks that the path alone is
copied. It then selects a word on the first line of the wrapped English row,
drags the end handle to the end of the row's last line, and checks that the
copy is the row's text as one line, without the indentation the phone adds in
front of continuation lines. Copies are read back by pasting into the app's
own input. Last, 取消 must leave the terminal live (no "回到最新输出" button).
Look at the screenshots for the highlight, the handles and the menu's place.
