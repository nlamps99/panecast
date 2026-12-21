# cmux DR2 downloads

Public page: https://ningzx.cn/panecast/cmux/

The native macOS app (`cmux DR2`) is built from our private self-hosted
repository `nlamps99/cmux-dr2` (branch `dr2-selfhost`), tracking upstream
`manaflow-ai/cmux` 2.0.0 (`v2.0.0-upstream-base`) with:

- Self-hosted Stack Auth profile (`https://cmux.drinklake.com`,
  `usernameDomain: users.drinklake.com`) sharing the same username and
  password as Panecast.
- Independent bundle ID `com.cmuxterm.app.debug.dr2.selfhost` and Sparkle
  auto-update feed `https://ningzx.cn/panecast/cmux/appcast.xml` signed with
  the DR2 Ed25519 key (`~/.cmuxremote/dr2-release/sparkle-ed25519-private.key`).
- Sidebar profile menu integration for Panecast mobile/web remote gateway
  ("Panecast 手机访问"), while preserving official cmux 2.0 local features
  (Chief, sub-agents, Agent chat panes, and embedded Chromium browser).

## Build & Release Steps

1. In `/Users/nzx/code/cmux-2-dev` (`dr2-selfhost`), sync upstream if needed
   (`./selfhost/sync-upstream.sh`), run package checks and a tagged Release
   build (`./scripts/reload.sh --config release --native-arch --build-only
   --keep-app build/dr2-out/"cmux DR2.app" --tag dr2-selfhost --name "cmux DR2"
   --bundle-id com.cmuxterm.app.debug.dr2.selfhost --no-global-cli-links
   --derived-data build/dr2-release`), then commit and push to `origin`
   (`git@github.com:nlamps99/cmux-dr2.git`). Never push custom changes to
   `upstream`.
2. Archive committed source and native submodules (`ghostty`, `ghostty-next`):
   `python3 distribution/cmux/source.py --repo /Users/nzx/code/cmux-2-dev --output SOURCE.tar.gz`.
3. Package, thin, strip, ad-hoc sign, and EdDSA-sign the Sparkle archive:
   `python3 distribution/cmux/package.py --app TAGGED_APP --repo /Users/nzx/code/cmux-2-dev --source SOURCE.tar.gz --source-commit SHA --output EMPTY_DIRECTORY --notes "..."`.
4. Mount the DMG read-only, verify the packaged app (`codesign --verify --deep --strict`),
   and test `install.sh` in an isolated directory.
5. Commit and push `distribution/cmux/` changes to `nlamps99/panecast`, load
   COS credentials, and publish:

```sh
python3 distribution/cmux/publish.py --public PUBLIC_DIR \
  --host root@175.178.106.217 \
  --previous-index-sha256 SHA_OF_REVIEWED_LIVE_INDEX
```

Large immutable artifacts (`dmg`, `zip`, `source.tar.gz`) are uploaded to
Tencent Cloud COS (`panecast/cmux/`), while `appcast.xml`, `release.json`,
`install.sh`, checksums, and static pages are atomically updated on
`ningzx.cn`, preserving `windows.json` and all other Panecast downloads.
