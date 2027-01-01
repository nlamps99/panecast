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
  ("Panecast 手机访问"), alongside Agent chat panes and embedded Chromium.
- The DR2 workspace assistant 车头 (0.5.3) for macOS. Click a local workspace’s crown to open its native conversation. Click the avatar to choose Codex or Claude Code, a model and a reasoning level for that workspace. The default follows this build’s global settings. After user consent, the selected model can learn preferences, review project notes overnight and follow up on open tasks. These calls can incur charges. The plus menu includes project memory, review records and check-in settings. History stays with the workspace and project across model changes. Changing providers requires renewed consent. The CLI remains available through `dr2-chief open`.
  Panecast uses the CLI on the selected Mac. Before asking for consent, Chief checks that Codex CLI can run with the required isolation options. After installing or updating the CLI, resend the original question.
  A local Antigravity terminal can receive a confirmed task via `派给 agy`. The tab and roster use the current session’s title when available and preserve manual names.
  See the [assistant README](../../experiments/chief/README.md) for the workflow syntax and agent permissions.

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
   `python3 distribution/cmux/source.py --repo /Users/nzx/code/cmux-2-dev --gateway build/distribution/gateway-public --workspace-chief --output SOURCE.tar.gz`.
   From 2.0.0 r4 onward, the source archive also includes the complete published
   gateway package (readable JS and licenses) and native helper sources in
   `selfhost/panecast/`. Use the same gateway directory for the application.
   When reusing a published gateway from its verified source archive, use
   `--gateway-source-root PREVIOUS/selfhost/panecast` with
   `--gateway PREVIOUS/selfhost/panecast/gateway-public`. This preserves the
   native helper sources from the same release.
3. Build the committed workspace Chief on Apple Silicon with
   `cargo build --locked --release --manifest-path experiments/chief/Cargo.toml --target-dir build/chief`.
   The extracted archive contains this crate under `selfhost/panecast/experiments/chief/`.
   The assistant links optchat-core under GPL-3.0-or-later. Keep its license, source, and the matching build scripts with the release.
   Pass the built binary to the packager. It installs the host and the
   `dr2-chief` symlink before signing and records the signed binary digest.
   Package, thin, strip, ad-hoc sign, and EdDSA-sign the Sparkle archive:
   `python3 distribution/cmux/package.py --app TAGGED_APP --repo /Users/nzx/code/cmux-2-dev --source SOURCE.tar.gz --source-commit SHA --revision r5 --chief build/chief/release/optchat-chief --gateway build/distribution/gateway-public --output EMPTY_DIRECTORY --notes "..."`.
   To repackage from an extracted source archive, the packaging scripts live in
   `selfhost/distribution/`. Set `--gateway selfhost/panecast/gateway-public`
   and place the stock Node arm64 archive named in `selfhost/release.json`
   in `build/distribution/cache/`. The packager checks the runtime checksum.
   The packager requires the Chromium runtime. The pinned CEF artifact
   (`scripts/cmux-next/cef-manifest.json`) is private to Manaflow. If the
   native build warns `CEF unavailable`, pass
   `--chromium-donor "/Applications/cmux NIGHTLY.app"` with an official
   build of the same upstream commit. The packager verifies Manaflow's
   signature, the upstream commit, the CEF and Chromium versions and the
   fork commit. It copies the engine, shim, five helper apps and remote
   browser host into the staged bundle, assigns the DR2 helper identifiers
   and signs the bundle. It also checks Chromium credits and helper JIT permissions.
4. Mount the DMG read-only, verify the packaged app (`codesign --verify --deep --strict`),
   and test `install.sh` in an isolated directory. In a tagged copy, run
   `openBrowser.chromium` and check the rendered page and renderer process.
   The default `openBrowser` action can silently fall back to WebKit.
5. Commit and push `distribution/cmux/` changes to `nlamps99/panecast`, load
   COS credentials, and publish:

```sh
python3 distribution/cmux/publish.py --public PUBLIC_DIR \
  --host root@175.178.106.217 \
  --keep-previous \
  --previous-index-sha256 SHA_OF_REVIEWED_LIVE_INDEX
```

The Mac disk image, update ZIP, source archive and versioned installer go
directly to Tencent Cloud COS (`panecast/cmux/`). The website receives
only the small files that point to these downloads. Existing DR2 clients
read `appcast.xml` on `ningzx.cn` and download the signed ZIP from COS.
Keep the previous COS files available for users already downloading them.
