# Browsing a terminal's folder and pulling files on the phone

Run `node client/e2e/terminal-files/fixture.mjs` (loopback broker on 4495,
HTTPS downloads on 4496). Its terminal sits in a folder with a PDF, a
Markdown file and `out/图表.png`. `project.file.link` answers with links to the
fixture's own HTTPS server, whose self-signed certificate it writes to
`/private/tmp/panecast-files-fixture/cert.pem`. Trust that certificate on the
dedicated simulator after any keychain reset:

```
xcrun simctl keychain <device> add-root-cert /private/tmp/panecast-files-fixture/cert.pem
```

Generate this XcodeGen project under a canonical `/private/tmp/` path and run
`PanecastFilesUITests` with the current app installed and no saved pairing.

The test opens ⋯ → 项目文件与 Git 改动, goes into `out` and back through the
path bar, opens `notes.md` in place, copies a link, and pulls the PDF, which
must open in Quick Look and leave "已取回 …" behind. The fixture prints every
`project.*` call and download, so a pull that never reached the download
server shows up there.
