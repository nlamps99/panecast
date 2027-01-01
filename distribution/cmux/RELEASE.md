# cmux DR2 0.65.2.2-r1

Built from upstream stable release `v0.65.2.2`, commit
`12023d89feb5425c766ba05e8d8e4cfc176e3991`. The upstream app version is
`0.65.2` (build 113). The custom source commit is
`aec9a774bbafca28c0037e79c3513d00c7c979ba`; its complete source archive is
published alongside the installers. Artifact sizes and SHA-256 values are
recorded in `release.json`.

The Release build targets Apple Silicon and macOS 14+. It installs as
`cmux DR2` with bundle ID `com.cmuxterm.app.debug.dr2.selfhost` and uses
`https://ipcraft.drinklake.com` for account, device, presence and relay
services. Native email/password login and personal Mac discovery are enabled.
Cloud VM rental, official telemetry and the official updater are disabled
for this self-hosted distribution. A complete server profile can be supplied
in `~/.config/cmux-dr2/server.json`; the packaged README describes its format.

Validation completed on 2026-11-10:

- Tagged optimized Release build succeeded with the upstream build wrapper.
- 19 scoped Swift source syntax checks and localization checks across 10
  catalogs and 9 locales passed.
- Five focused profile, account and live authentication tests passed,
  including login, team resolution, token refresh and isolated sign-out.
- Three app-model and device integration tests passed, including password
  presentation/retry, signed WebSocket enrollment, device directory loading,
  API ticket and relay credential renewal, and temporary device revocation.
- 16 of 17 scoped static checks passed. The remaining feature-flag date check
  also fails on the untouched stable release: upstream expiry dates for
  `ios-feed-performance-release`, `agent-inbox-quick-view-enabled-release`
  and `conversation-sidebar-release` precede the verification date.
- Bundled terminal helper provenance was verified against the upstream
  GitHub Actions attestation for commit
  `786ab29824b470de376a8030d60f1445dde241cc`.
- The ARM64 package passed deep, strict signature verification and the
  bundled CLI version check. The DMG passed image verification and a
  read-only mount inspection of the app, profile, identity, instructions and
  Applications link.
- Installer tests passed for a fresh install, upgrade with backup, and a
  corrupted download. A checksum failure preserved the installed app and
  existing backup. All test installs were isolated and removed afterward.

The package uses ad-hoc signing and is not Apple-notarized. The installer
verifies its pinned archive hash and app integrity before removing this
app's quarantine attribute. Native UI interaction and an interactive
two-Mac terminal session have not been verified. This release's verification
does not modify or launch the user's installed official cmux application.

Publication uses `publish.py`, followed by HTTPS size/hash verification of
all four artifacts, installer alias comparison, existing-download inventory
comparison, and dr2 service health checks. Local build and deployment
receipts are retained under the ignored `build/cmux/verification/` directory.

Published and verified on 2026-11-10 at
https://ningzx.cn/panecast/cmux/ from website commit
`ec316e8fef95ef52846afce38b1e3f5165f99084`. All four artifacts were read back
in full over public HTTPS and matched the recorded byte sizes and SHA-256
values. The download pages, metadata, checksum files and installer alias
matched their local sources. All 116 pre-existing download files retained
their sizes and modification times, and existing text metadata retained its
hashes. Both dr2 device and presence health endpoints returned HTTP 200 with
the expected service responses. The previous download-center index remains
available in the deployment staging backup for recovery.

## r3（2026-11-11）

源码提交 `e8f57db41dde8c121e66e612c6924d1ff134929e`（本地 `dr2-selfhost` 分支，r2 未单独发布）。构建号
`113.3`，服务地址 `https://cmux.drinklake.com`。改动：

- 侧栏左下角「手机访问」：读取已安装的 Panecast 网关、配置、launchd 任务与下载站版本，
  一键在新终端标签页运行安装、`setup`、升级（安装器 / Homebrew / npm）或 `start`；运行中可显示配对二维码、
  重启、查看日志。状态逻辑在 `Sources/PanecastGatewayStatus.swift`，由 `selfhost/PanecastGatewayVerification`
  在临时目录测试全部状态与命令。
- `.selfhost` 包默认「自动化模式」套接字，网关无需授权即可连接。
- 自有 Sparkle 更新源 `https://ningzx.cn/panecast/cmux/appcast.xml` 与 dr2 EdDSA 公钥，取代 r1 中残留的
  官方源和密钥（r1 手动检查更新可能被官方 cmux 覆盖）；`.selfhost` 包不再被当作开发版禁用更新器，
  并一次性修复 r1 写入的「自动检查关闭」。r1 用户需手动安装一次。

验证：DR2 socket 设置 18 项、更新器 38 项、网关状态 4 组测试通过；Release 构建、ad-hoc 签名、DMG 校验通过。
本机实测：r3 与 CLI 0.1.7 同时接入官方 cmux 与 DR2（两个来源在线，DR2 无授权）；用本机测试源完成
`113.2 → 113.3` 的真实下载、签名校验、安装与重启；安装器全新安装、升级备份、损坏下载拒绝均通过。

发布：大文件（dmg、zip、源码）在 COS `drink-1304262565` 的 `panecast/cmux/`（对象级公开读），
`appcast.xml`、`release.json`、页面与安装脚本在 ningzx.cn。服务器端核对四个产物 SHA 一致。
首个 r3 安装器 `install-cmux-dr2-0.65.2.2-r3-macos-arm64.sh` 从 ningzx.cn 下载，保留；`install.sh` 改指向
从 COS 下载的 `install-cmux-dr2-0.65.2.2-r3-cos-macos-arm64.sh`，隔离目录实测 20 秒装好 r3。

## r4（2026-11-11）

源码提交 `08d503468259585b2b31729f658cdfcb98673ec3`，构建号 `113.4`。登录框改为用户名：自建配置的
`usernameDomain`（`users.drinklake.com`）把 `nzx` 映射为 `nzx@users.drinklake.com`，与 Panecast broker 共用
同一账号服务；含 `@` 的输入仍按邮箱处理。打包脚本要求该域名一致。配置测试与 9 语言本地化检查通过。

发布：dmg、zip、源码先上传 COS 并核对 SHA，再更新 ningzx.cn 的页面、`install.sh`（从 COS 下载）、
`release.json` 与 `appcast.xml`；服务器端四个产物 SHA 一致。r3 用户会在左下角收到 r4 更新。

注意：构建目录中的原始 App 的构建号是未打包的 `113`，运行后会被线上 appcast 当作旧版而自动更新覆盖；
本地验证应使用打包后的 App。

## r5（2026-11-11）

源码提交 `139bd2599614de15fe023d841144314fe3d5c4ae`，构建号 `113.5`。设备发现与连接凭证按团队签发：自建版在已登录
账号没有团队时自动创建个人团队（直接走 Stack Auth，自建服务没有 cmux web 后端），并选中。自建登录页把
Stack Auth 错误（密码错误、格式错误、请求过多、网络）显示为可读文案，替代 `StackAuthError error 1`。
认证模块团队测试 17 项、自建登录验证 3 项、9 语言本地化检查通过。大文件经 COS 发布，服务器端 SHA 一致。

## r6（2026-11-11）

源码提交 `b4bc39c32d863062e4e1b574e8e0ab51cde6153d`，构建号 `113.6`。修复同一账号的两台 Mac 互相发现不了：
Release 版把 v2 设备身份（安装 ID、Ed25519 密钥）只存在数据保护钥匙串，而 ad-hoc 签名的 App 没有钥匙串访问组
entitlement，写入一律返回 `-34018`（errSecMissingEntitlement）。v2 主机一直以 `persistence_failed` 重试，从未连接
`/v2/` 登记设备或拉取设备目录。自建版改为存放在 `~/Library/Application Support/<bundle id>/cmux-iroh-v2/selfhost-keys/`
（目录 0700、文件 0600），与上游开发版做法一致；登录凭证原本就有文件兜底，不变。

验证：Release 构建通过；本机运行打包后的 r6，1 秒内 `session-ready`，设备目录与中继凭证刷新成功，iroh 端点经
`ipcraft.drinklake.com` 中继上线。发布后 appcast、release.json、安装器与本地一致，COS 上 dmg、zip、源码完整下载
SHA 一致，下载中心首页未改动。两台 Mac 之间的实际连接要等另一台升级 r6 后验证。

## r7（2026-11-11）

源码提交 `82104d78bb91b37ae2e7db86eaf9addbb2fb19c0`，构建号 `113.7`。移植上游 cmux 尚未合并的 PR #22735
（manaflow-ai/cmux，2026-11-11 的合并差异）：「我的设备」查看另一台 Mac 时，鼠标移动或滚动会把鼠标报告当文字打进
Codex、Claude Code 等程序，Esc 变成 Esc 加 `[27u`（上游 #38315、#35720、#21775）。三处原因：查看方恢复鼠标模式时
先开后关，SGR 程序收到 X10 报告；查看方转发了镜像终端自己的查询回复和焦点报告；被连方把不认识的转义序列拆成 Esc
加文字。源码与测试原样适用于 v0.65.2.2，只在 Xcode 工程中手工登记新的 app 测试文件。修复分别在查看方和被连方，两台
Mac 都需要 r7。#35720 中的空白标签、输入丢失、假断开等其他问题上游尚未修复。

验证：CMUXMobileCore 渲染网格回放 99 项（含 5 项新的鼠标模式测试）、CmuxTerminal 输入解析与回复过滤 3 组 18 项通过；
Release 编译验证与正式构建通过；本机运行打包后的 r7，v2 会话、设备目录与另一台 r6 Mac 的入站连接正常。发布前确认
cmux 页面文件与线上（含 Windows 区块）一致、包内无 Windows 文件；发布后 appcast、release.json、安装器与页面一致，
COS 上 dmg、zip、源码完整下载 SHA 一致，`windows.json` 与下载中心首页未改动。两台 Mac 之间的实际鼠标与滚动效果待用户验收。

## 2.0.0-r1（2026-12-21）

升级至上游 **cmux 2.0.0** 原生架构（`CmuxNext`，上游基线提交 `2e047c0d4dadee6596b5e2ea27b4fce985d8f8da` + `chief-dev`
修复），自建源码仓库 `nlamps99/cmux-dr2` 分支 `dr2-selfhost` 提交 `c481507adbd6c7731b065e5c95593d76efd69e85`，构建号
`117.1`（旧版 `0.65.2` 构建号 `113.7` 可通过同一 Sparkle 源平滑升级）。核心改动：

- **统一账号体系（与 Panecast 同号同密）**：保留 `https://cmux.drinklake.com` 自建 Stack Auth 配置与
  `usernameDomain: users.drinklake.com`（`<username>` 自动映射为 `<username>@users.drinklake.com`），无团队时直连 Stack Auth
  自动创建个人团队，并使用独立凭据存储（`<bundleID>.auth.<projectID>`）；禁用官方 Cloud VM、DeviceHub 与 Sentry 遥测。
- **Panecast 手机访问菜单**：在 2.0 侧栏左下角头像菜单集成「Panecast 手机访问」，支持检测网关与 launchd 状态、一键安装 /
  配置 / 升级 / 启动、扫码配对、重启与查看日志；Panecast 网关自动识别 `cmux DR2` 2.0（`cmux-tui` v2 协议，含终端与 Agent
  交互式提问渲染）。
- **自有 Sparkle 更新驱动**：适配 2.0 `CmuxNextUpdater`（`SUAllowsAutomaticUpdates = false`，由侧栏更新卡片驱动），更新源保持
  `https://ningzx.cn/panecast/cmux/appcast.xml` 与原有 DR2 Ed25519 公钥，并关闭 `files.cmux.com` 官方公告/推送/强退侧车请求。
- **源码仓库与上游同步脚本**：维护私有仓库 `nlamps99/cmux-dr2`（`upstream-base` tag `v2.0.0-upstream-base`），内置
  `selfhost/sync-upstream.sh` 支持后续一键三方合并上游 cmux 2.0 更新。

验证：`check-package-dependency-lists.py` 静态依赖检查通过；`CmuxAuthRuntime` 22 组 178 项认证单元测试通过；2.0.0 Release
构建、thin/strip、inside-out ad-hoc 签名（`codesign --verify --deep --strict`）、Sparkle EdDSA 签名校验、DMG 只读挂载与隔离目录安装器测试通过。

## 2.0.0-r2（2026-12-22）

源码提交 `817d528a640c022849881ddf1a8352d87d8be381`，构建号 `117.2`。修复与增强：

- **修复左下角头像菜单 `Sign In` 置灰问题**：将账号登录可用性 `CloudService.authUnavailableReason` 与官方 Cloud VM 可用性
  `CloudService.unavailableReason` 解耦（`CloudHandlers.bindAccount` 改读 `authUnavailableReason`），恢复侧栏菜单、命令面板及
  引导页 `palette.auth.signIn` 直接可点击弹出自建用户名密码登录面板。
- **隐藏官方 Cloud 虚拟机菜单项并直连 `Connect Phone`**：自建版将 `palette.openCloudPane` 标记为不可用，使左下角头像菜单自动隐藏
  无效的官方 `Cloud` 菜单项；同时将 `palette.mobileConnect`（Connect Phone）在自建版下直连至 `PanecastGatewayMenuBuilder.connectPhone`
  （已安装则弹出扫码配对二维码，未安装则一键安装并登录）。
- **增强网关安装路径检测**：`PanecastGatewayStatus.findInstallation` 新增对 `/opt/miniconda3/bin/panecast` 与
  `~/Library/LaunchAgents/com.nzx.panecast.hub.plist` 中 `ProgramArguments` 路径的自动探测。

## 2.0.0-r3（2026-12-26）

macOS 14 及以上，Apple Silicon，构建号 `117.3`。修复「新建 Chromium 标签页」提示当前版本没有 Chromium 的问题。
默认标签页使用 Chromium 159，设置中仍可选择 WebKit。用户无需安装 Chrome。

本次重新打包 r2 的原生程序。对应源码归档为 `817d528a640c022849881ddf1a8352d87d8be381`。
与线上 r2 相同，原生程序记录的构建基线为 `c481507adbd6c7731b065e5c95593d76efd69e85`，
构建时有未提交更改。两份包的主程序和分享扩展在签名区之前的字节一致，原有框架和终端程序未变。
新增的 CEF、桥接库、辅助进程及远程浏览器宿主来自同一上游提交的官方 NIGHTLY 构建
`2.0.0-nightly.5056615862001`。打包时核对签名团队、提交、架构、CEF 版本及 Chromium 版本和分支提交。

在隔离副本中验证了 Chromium 与 WebKit 的新建标签页命令、网页脚本和点击操作。检查了 DMG、
应用签名完整性、辅助进程 JIT 权限、全新安装、从 r2 升级和旧版备份。r2 自带的 Sparkle 识别
`117.3` 为新版本，r2 的公钥可以验证更新 ZIP。安装包、更新 ZIP、源码包和版本化安装脚本由 COS
直接提供，旧客户端继续在 `https://ningzx.cn/panecast/cmux/appcast.xml` 查询更新。

## 2.0.0-r4（2026-12-30）

macOS 14 及以上，Apple Silicon，构建号 `117.4`。原生应用和源码归档来自同一份干净提交
`821ca7fd3a36ac9a799df80e0de44a0fa101c009`。本次内置 Panecast 网关 `0.1.29` 和 Node.js `22.23.4`。

- 登录 DR2 后，手机登录同一账号即可访问这台 Mac。退出 DR2 会停止内置网关，注销账号会撤销设备授权。
- 如果已配置独立网关，DR2 沿用原配置。官网脚本安装的旧版可在左下角头像菜单的「Panecast 手机访问」升级一次。Homebrew 和 npm 仍由原包管理器升级。
- 服务端发布新版后，在线网关收到签名通知就开始从 COS 下载，离线时在重连后补收。等全部手机和桌面连接断开约 3 秒后才切换。新版本启动或连接失败时回退。
- 安装包、更新 ZIP、完整源码和版本化安装脚本由腾讯云 COS 提供。官网和 COS 提供更新清单，现有 DR2 客户端继续读取官网 Sparkle 源。应用采用 ad-hoc 签名，未经过 Apple 公证。

发布前在隔离目录完成全新安装、从 r3 升级与备份核对。r3 的 Sparkle 识别了新版并通过公钥验签。
在带单独标签的副本中，默认浏览器、Chromium 159 和 WebKit 都成功打开网页、运行脚本和点击按钮。
使用模拟账号和本地测试服务，验证了内置网关的两次启动、同设备复用、退出清理与注销撤权。

## 2.0.0-r5（2026-12-31）

macOS 14 及以上，Apple Silicon，构建号 `117.5`。原生应用沿用 r4 的提交
`821ca7fd3a36ac9a799df80e0de44a0fa101c009`、Chromium 159、内置网关 0.1.29 和 Node.js 22.23.4。
新增工作区 Chief 0.2.0，源码与模板见源码包中的 `selfhost/panecast/experiments/chief/`。
`SOURCE-REVISIONS.json` 记录对应的 Panecast 提交，`release.json` 记录已签名的 Chief 可执行文件的 SHA-256。

在目标工作区的项目目录运行 `dr2-chief open`，切到 Chief 标签，输入 `结构`。
`结构 代码` 和 `结构 科研` 分别展示两种分工。也可以输入 `编排 会审 甲 + 乙 → 丙`，
让甲乙各自交付后再交给丙。将 `+` 换成 `↔` 可以加入一轮互评。
每个工作区单独保存成员、分工、任务和验收结论。独立预览版的记录不自动导入。

只读角色需要登录 Claude Code，确认派工后会把相关材料交给模型服务。
手动交付无需调用模型。已有 Codex 和 Claude 会话沿用自身的工具与文件访问权限。
应用使用 ad-hoc 签名，尚未通过 Apple 公证。应用内更新仍由 DR2 的 Sparkle 公钥验证。

在隔离目录验证了全新安装、从 r4 升级及旧版备份。r4 的 Sparkle 能识别并验签新 ZIP。
正式包通过三个工作区的隔离与协作测试，包括同名工作区、跨区拒绝交付、互评、断点恢复和验收记录。
在单独标识的应用副本里验证了 Chromium 159 和 WebKit 网页加载与点击。测试未调用真实模型。

## 2.0.0-r6（2026-12-31）

macOS 14 及以上，Apple Silicon，构建号 `117.6`。在正式版 cmux DR2 的应用菜单中选择「检查更新…」即可获取本次更新。

- 在左侧栏右键本机工作区，选择「新建 Chief」，或将鼠标移到工作区名称上，点击图钉左侧的皇冠。
- 已打开的 Chief 标签可以用同一个入口切回。程序会核对标签实际运行的命令，保留同名普通终端。原来的 `dr2-chief open` 仍可用。
- 延续 r5 的工作区 Chief 0.2.0、Chromium 159 和 Panecast 网关 0.1.29，使用相同的应用标识和 Sparkle 更新公钥。应用使用 ad-hoc 签名，尚未经过 Apple 公证。

使用 r5 自带的 Sparkle 和公钥验证了更新清单与 ZIP，在隔离目录完成全新安装、升级和旧版备份测试。用独立副本检查了右键菜单与皇冠按钮、同名工作区、连续点击和关闭后重新打开。手动交付测试覆盖任务隔离、互评和中断后恢复，未调用真实模型。

## 2.0.0-r7（2027-01-01）

macOS 14 及以上，Apple Silicon，构建号 `117.7`。已有 cmux DR2 的用户可在应用菜单中选择「检查更新…」。

- 工作区助手「车头」升级至 0.5.0。点击工作区旁的皇冠，或右键选择「新建车头」，即可在原生对话页提问。点击头像选择 Codex 或 Claude Code，配置模型和推理强度。
- 车头会记住偏好、决定和待办。记忆按工作区和项目隔离。同一项目换模型可以继续对话，切换服务需要重新同意。点「＋」可查看记忆和跟进状态。
- 同意 AI 对话后，自动整理与主动跟进默认开启，可能产生额外模型费用。可分别发送「关闭夜间整理」「关闭跟进」停用。
- 沿用 r6 的应用标识、Sparkle 更新公钥、Chromium 159 和内置网关 0.1.29。应用使用 ad-hoc 签名，尚未经过 Apple 公证。

用 r6 自带的 Sparkle 和公钥核对更新清单与 ZIP 签名。在临时目录内验证全新安装、升级与备份，检查同名工作区隔离、移动标签、模型选择、原生对话和内置浏览器。源码包包含车头对应的 Rust 源码、数据库迁移、OptChat 上游说明及许可证。

## 2.0.0-r8（2027-01-01）

macOS 14 及以上，Apple Silicon，构建号 `117.8`。已有 cmux DR2 可以直接在应用菜单中选择「检查更新…」。

- 车头 0.5.2 可以给本工作区里已接入 cmux 钩子的 Antigravity 终端派工。先输入 `成员`，再发送 `派给 agy 任务内容`。执行前会让你核对成员、任务和权限。
- 顶部标签和车头成员列表使用本机当前 agy 会话的标题。会话还没有标题时用短编号区分。保留手动命名，不更改工作区名称。
- 终端派工会再次核对会话、目录和前台进程。重启 agy 后请重新选择目标。只引用编号或没有正文的回执不会推进下一步，定时终端派工也会核对本次任务编号。
- 保留独立的应用标识、更新公钥、Chromium 159 和内置网关 0.1.29。应用采用 ad-hoc 签名，尚未经过 Apple 公证。

## 2.0.0-r9（2027-01-01）

适用于 macOS 14 及以上的 Apple Silicon Mac，构建号为 `117.9`。在 cmux DR2 菜单中选择「检查更新…」即可升级。

- 车头 0.5.3 支持查找 nvm、fnm、mise 等工具安装的 Codex CLI，并在询问授权前检查命令能否按要求运行。缺少 CLI 或版本不兼容时，会分别提示如何处理。
- 手机和电脑对话使用同一工作区保存的模型和推理强度。使用 Codex 时，请在 Panecast 选中的 Mac 上安装并登录 Codex CLI。安装或升级后，在原工作区重新发送问题。
- 内置 Panecast 网关更新至 0.1.31，支持从手机调整工作区车头模型。沿用 r8 的应用标识、Sparkle 更新公钥和 Chromium 159。应用采用 ad-hoc 签名，尚未经过 Apple 公证。
