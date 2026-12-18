# Codex's images in the terminal view

Run `node client/e2e/terminal-agent-images/fixture.mjs` first. It starts a loopback broker on port 4484, with one terminal that runs a Codex session. Codex's last turn looked at a screenshot. The terminal screen shows only Codex's text. `terminal.conversation` reports the image on that turn's `exec` call, the way the gateway reports Codex's image tool, and `project.read` serves the image.

Generate this XcodeGen project under a canonical `/private/tmp/` path. Run `PanecastAgentImagesUITests` with the current app installed and no saved pairing.

The test opens the terminal, which shows the terminal view by default. It then checks these steps:

1. The 「查看Codex 图片」 chip appears over the screen.
2. Tapping the chip opens the image preview, and the picture loads.
3. Closing the preview brings the chip back.

The fixture prints every `terminal.conversation` and `project.read` call.
