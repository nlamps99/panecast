# 统一网关：cmux、tmux、Codex

一台电脑运行一个 Panecast hub，手机配对一次后可以查看和操作这台电脑的所有来源。
来源可以同时存在，手机的「来源」页显示连接状态和实际能力；终端从「工作区」打开，
Codex 使用独立的会话、消息、命令输出、文件修改和待确认请求界面。

微信入口可通过 `panecast weixin login --browser` 绑定本人微信，再选择 cmux 终端收发文字。
扫码、命令、通知规则和恢复方式见 [微信接入](WEIXIN.md)。

需要由一个负责人跟进多个任务时，运行 `panecast supervisor start` 创建可见的 cmux
「监工」工作区。微信统一与它对话，任务状态保存到本机，见 [监工](SUPERVISOR.md)。

需要 Node.js 22+。tmux 来源需要 tmux 3.2+；cmux 来源使用安装包自带的 Swift relay（macOS 13+），
也可以接入已安装的 relay；Codex 来源需要支持 App Server 的 Codex 安装。本地验证使用 codex-cli 0.166.0。

## 安装与配对

运行 `panecast setup` 登录账号即可：broker 自动分配 relay ID、relay token 和配对码，网关自动接入
这台电脑上能找到的全部来源，每个来源都拥有全部权限（查看、输入、创建和关闭终端、操作 Codex），
不需要任何授权命令。然后 `panecast start`，手机登录同一账号即可。

自动接入的来源：

| 来源 | 条件 |
|---|---|
| tmux | 已安装 tmux |
| Codex | 用过 Codex（存在 `~/.codex`），以 `managed` 模式运行，可新建和继续会话 |
| Codex 桌面会话 | 运行过 `panecast desktop prepare` |
| cmux | 安装过或运行过 cmux（官方版、nightly、自建版如 cmux DR2 均可）。每个 cmux 应用各是一个来源，各用一个只监听本机回环地址的自带 relay；已安装并开启局域网配对的 relay 用于官方版 |

网关启动时检查一次，之后每分钟再查，之后安装或启动的来源会自动加入，不用重启。已有的
来源不会被修改。`panecast sources list` 查看已接入的来源。要停用某个来源，把它从
`~/.cmuxremote/hub-relay.json` 的 `sources` 中删除，运行中的网关一秒内生效。

开发时也可以从仓库运行：复制 `hub.example.json` 到 `~/.cmuxremote/hub-relay.json`（权限 0600），
填写 broker 地址、relay ID 和 relay token，然后 `npm run hub -- serve`。每台电脑使用独立的 relay ID。
**不要让旧 relay 和 hub 同时用同一个 ID 连接同一 broker**；用 `panecast setup` 自动分配时
hub 会拿到自己的新 ID。

未登录账号的手机可运行 `panecast pair` 扫码。可选局域网直连：在配置顶层添加
`"host": "0.0.0.0"`、`"port": 4400` 和 `"lan": { "pairing_code": "独立随机配对密钥" }`，
然后运行 `panecast pair --lan-host 192.168.1.42`。不配置 `lan` 时不会打开手机 TCP 监听端口。

同一台电脑上的 Panecast 桌面版不经过服务器：hub 启动时只在 loopback 上监听
（端口同 `port`，默认 4400），并在状态目录写入只有当前用户可读的
`local-gateway.json`（0600），内含一个本机设备凭据。桌面版读取它直接连接本机网关，
按键和画面不再绕到 broker。凭据每次 hub 启动时轮换，只接受 loopback 连接，关闭 hub
时撤回；同一用户本来就能读取 hub 自己的配置，因此不扩大权限。端口被占用时保持原样
（桌面版继续走服务器）。在配置顶层设置 `"local_gateway": false` 可以关闭。

## 安全边界

- 所有已配对的手机和登录同一账号的设备都拥有全部来源的全部权限。
- 手机不能提交任意来源地址、可执行程序或密钥。来源配置和密钥留在电脑上。
- Codex 自身的登录、项目权限、沙箱和审批仍然有效。hub 不覆盖这些设置，审批需用户点击回应。
- broker 延续现有 TLS 中转协议，不是端到端加密。
- 设备级撤销使用 broker 设备管理；通过管理 CLI 撤销的在线设备会在下一次同步时断开
  （默认最多 15 秒）；HTTP 撤销会立即断开。LAN 的 `DELETE /v1/devices/me` 会同时断开该设备
  已有连接。更改 broker、监听端口和 APNs 等非来源配置需要重启 hub。

## 文件夹同步（`sync.*`）

Mac 桌面版的「文件夹同步」通过网关读写这台电脑上的文件夹（`src/hub/folder-sync.mjs`），
同步规则在客户端（`client/src/sync/`）。

- 已配对的设备可以同步个人文件夹或 `/Volumes` 下的任意文件夹，但不能是个人文件夹本身，
  也不能是 `~/.ssh`、`~/.cmuxremote`、`~/.claude`、`~/.config`、`~/Library` 等。
- 分享窗口的访客只能同步分享目录本身，传来的 `root` 会被忽略。
  - 路径不能经过任何链接（macOS 的 `O_NOFOLLOW_ANY`）。
  - 有硬链接的文件不读也不写。
  - 隐藏文件和文件夹既不列出也不写入。
  - 只支持 macOS 上的网关。
- 每次写入和删除都带上客户端看到的文件状态（`expect`）。文件在这期间被改过，网关会拒绝。
- 文件分块写进网关自己的目录，最后一块到达后，在目标旁边建一个隐藏临时文件，再改名覆盖。
- 删除的文件移到废纸篓；废纸篓不收时，放进 `<state>/sync/trash/<日期>/`。
- 单个文件最大 100 MB，访客 50 MB。客户端默认跳过超过 20 MB 的文件。
- `sync.scan` 用文件监听生成一个标记，文件夹没变时只回这个标记。客户端带上自己手里那份列表的编号（`base`），网关只回变化的条目（`changed`、`removed`）；没有变化时回 `same`。网关重启后就不认识这个编号了，会回完整列表。
- `sync.read` 带上 `accept: ['deflate-raw']` 时，适合压缩的文件分块会压缩后再回；图片、视频、压缩包、Office 文档原样回。`sync.write` 接收 `encoding: 'deflate-raw'`，解压后超过一个分块就拒绝。
- `sync.move` 在文件夹里移动文件（对方那边改了名或挪了位置），先移到网关自己的目录，再移到新位置，每一步都只操作当前所在文件夹里的一个名字。
- 同步请求走单独的通道，不会排在打字输入后面。

## cmux

cmux 通过 Swift relay 接入，保留其终端订阅、历史和项目文件协议。两种方式：

- **网关自带的 relay（默认）**：安装包在 `vendor/darwin/cmux-relay` 附带通用二进制。网关从 `/Applications`、
  `~/Applications` 中 cmux 应用的 bundle ID 和各版本的 socket 标记识别本机每个 cmux 应用，给每个应用一个
  relay 和一个来源：官方版是 `cmux`，状态目录 `cmux-gateway/`；其他版本是 `cmux-<版本>`（例如
  `cmux-dev-dr2-selfhost`，名称取应用名「cmux DR2」），状态目录 `cmux-gateway-<版本>/`。每个 relay 只监听
  `127.0.0.1`（从 4401 起找空闲端口），配置里的 `cmux_variant` 把它固定到对应应用，用
  `cmux-relay devices add` 给网关发凭据；来源配置带 `"managed": true`、`variant` 和 `state_dir`。relay 随网关
  启动、异常退出时各自退避重启、随网关停止；设备与收件箱记录在各自目录中，日志是目录下的 `relay.log`。
  0.1.6 创建的单个 `cmux` 来源升级后保留原端口和凭据，固定到官方版；电脑上只有一个其他版本时固定到那个版本。
- **已安装的 relay**：`~/.cmuxremote/relay.json` 开启了局域网配对（有 `lan.pairing_code`，监听非回环地址）
  时，网关用局域网 IP 登记名为「Panecast 网关」的设备，之后走 loopback 连接。

固定到某个版本的 relay 只读该版本的标记（例如 cmux DR2 的 `/tmp/cmux-dev-dr2-selfhost-last-socket-path`），
优先选择有进程监听的 socket，不会连到另一个 cmux。未固定的 relay（已安装的旧 relay）依次查找
`CMUX_SOCKET_PATH`、官方版标记，再按修改时间查找 nightly、RC、staging 和带标签开发版的标记。

cmux DR2 从 r2 起默认使用「自动化模式」，网关直接可连，无需下面的步骤。
cmux DR2 从 r3 起在侧栏左下角显示「手机访问」：未安装、待设置、可更新、未运行时一键在新终端标签页里运行
对应的官方命令（安装器、`panecast setup`、升级、`panecast start`），运行中可显示配对二维码、重启或查看日志。

官方 cmux 默认只接受在它自己终端里启动的程序（「仅限 cmux 进程」）。由后台服务启动的 relay 需要以下任一授权：

- 在该 cmux 的终端里运行一次 `panecast restart`（或 `setup`、`start`、前台 `serve`）。网关按终端的
  `CMUX_BUNDLE_ID` 把 cmux 发给该终端的授权保存到对应应用 relay 目录的 `socket-control-capability`（0600），
  只给这个应用的 relay 使用。官方版的授权在 cmux 重启后
  仍然有效；开发版（包括 cmux DR2 r1）每次启动换新，重启 cmux 后需要再运行一次。
- 在 cmux 设置中把「套接字控制模式」改为「自动化模式」，允许以当前用户身份运行的程序连接。
- 「密码模式」：relay 读取 cmux 保存的套接字密码文件。

授权缺失时，手机「来源」页的 cmux 显示「cmux 拒绝了网关的连接」及上述做法；cmux 没有运行时显示
「没有找到正在运行的 cmux」。

手机终端顶部可切换「对话 / 终端」。对话模式把正文显示为气泡，连续工具执行默认
折叠，点按摘要可以展开；发送消息仍通过当前 surface 的输入通道发送文字和回车。
需要审批时可切回终端，或展开「终端按键」操作。

`terminal.conversation` 根据 cmux `surface.resume.get` 的精确会话绑定读取本机 Codex / Claude Code
记录，不按项目目录猜测会话。终端里正在运行的交互式 Claude Code 优先：它在
`<claude_home>/sessions/<pid>.json` 里记着当前会话（/clear、/resume 后会更新），网关按进程环境里的
`CMUX_SURFACE_ID` 对上终端；cmux 的绑定只靠它的 hook 更新，可能还指着这个终端以前的会话。
cmux 来源必须连接本机 loopback relay；远程来源、没有
绑定的普通 shell 和旧 relay 会显示终端输出。自定义记录目录可在来源配置中指定
`codex_home` 或 `claude_home`，默认使用环境变量和用户主目录。分页 cursor 绑定会话
和文件身份，读取不会恢复会话、创建任务或发送输入。

终端窗口、工作区、surface 和通知 ID 都带来源命名空间，因此不同后端相同 ID
不会互相覆盖。

请求分两条通道处理：输入、订阅和其他写操作按到达顺序逐个执行；只读请求（列表、历史、
对话记录、项目文件等）并行执行，慢读取不会挡住后面的按键。`surface.input`
（`{workspace_id, surface_id, items: [{text} | {key}]}`，最多 512 项、256 KiB）把客户端在上一次
往返期间输入的文字和按键在 hub 上按顺序送到指定终端，不改变 Mac 上的焦点；相邻的文字合成一次
`surface.send_text`（tmux 相邻按键也合成一次 `send-keys`）。中途失败时错误的 `data.sent` 说明已送达
几项，失败的那一段算作未送达。`terminal.paste`（cmux）带 `submit_key: 'return'` 时粘贴并提交；
不带 `submit_key` 时只粘贴不提交（多行输入、Shift+Enter），文字可以只是空白（例如 `"\n"`），
不能为空、不超过 64 000 字符。旧网关对不带 `submit_key` 的请求返回 `invalid_params`，客户端据此退回旧做法。
按键名同时接受 Panecast 的 `pgup`/`pgdn`、`ctrl-c` 和 cmux 的 `pageup`/`page_up`、`ctrl+c`。
`surface.action`（仅 cmux、仅本人连接）只允许给终端改名：`{workspace_id, surface_id, action: 'rename', title}`
（title 去掉空白后不能为空，不超过 200 字符）或清除名称 `{workspace_id, surface_id, action: 'clear_name'}`；
其余动作返回 `invalid_params`，分享访客一律拒绝。`terminal.conversation.batch`（`{requests: [...]}`，最多 64 项）
一次读取多个终端的对话状态，每项单独返回结果或错误。旧客户端仍可使用逐项请求。cmux 和 tmux 的文字输入、按键、终端管理、历史、附件和项目读取
使用现有手机界面。cmux 来源掉线不会阻断其他来源。

## tmux

默认连接当前用户的 tmux server；用来源字段 `tmux_socket` 指定 `tmux -L` 名称。
可添加多个不同 ID 的 tmux 来源。关闭工作区会结束对应 tmux session 及其进程。

任务通知 hook 可在 tmux 内调用：

```sh
node /path/to/panecast/relay-tmux/src/hub/cli.mjs notify \
  --source tmux --needs-input --title '等待确认'
```

任务完成用 `--completed`，失败或阻塞用 `--failed`。普通进度不推送；省略这些标记时，
只识别明确的“任务完成”“等待确认”等通知标题。APNs 配置沿用 [tmux relay 文档](README.md)。

cmux 的通知（Claude Code、Codex 做完一轮或请求权限）在事件里不带文字，hub 收到后用
`notification.list` 读回内容再推送（`src/hub/cmux-alerts.mjs`）。推送里写着终端名、状态
（已完成 / 等你确认 / 等你回复）和 agent 说的话。人在电脑前时手机不响：这台 Mac 两分钟内
有键鼠操作，或者桌面版发来了 `client.presence`（`src/hub/presence.mjs`）。这时做完的
一轮不推送；提问先留着，人离开时还没回答才推到手机，在 cmux 里回答或已读就不再推。

## cmux TUI（cmux DR2 for Windows）

来源类型 `cmux-tui` 通过 manaflow-ai/cmux 的 `cmux-tui` 公开命令行操作一个命名会话：

```json
{ "id": "cmux-tui", "type": "cmux-tui", "name": "cmux DR2", "binary": "C:\\Users\\me\\AppData\\Local\\cmux-dr2\\bin\\cmux-tui.exe", "session": "main", "owner": true }
```

列表用一次 `session current snapshot`；画面用 `terminal … screen read`（cmux 省略屏幕底部空行，
网关补齐到屏幕高度再拼接历史，按屏幕 revision 缓存历史）；输入用 stdin 写入和按键组合。
网关在 `PATH` 或 `PANECAST_CMUX_TUI` 找到 `cmux-tui` 时自动加入来源；Windows 上带 `owner`，
网关在没有窗口时也保持该会话运行，打开的 cmux 窗口 attach 到同一会话。其他系统不自动启动会话。
Windows 打包与发布见 [distribution/cmux-windows](../distribution/cmux-windows/README.md)。

## Codex 的两种接入模式

| mode | 数据与能力 | 适用情况 |
|---|---|---|
| `managed` | hub 启动并管理一个独立 App Server，可以查看历史、新建和继续会话 | 默认；从手机启动 Codex 工作流 |
| `attach` | 连接已有 App Server，可续写、追加、停止、回应审批 | 桌面 App 桥接或已有服务开放本地 socket / WebSocket |

旧配置中的 `history` 模式按 `managed` 处理。恢复一个历史会话前会检查它是否仍在另一个进程中运行，
是则拒绝恢复，可以从这段历史新建对话。

`managed` 使用 `codex app-server --listen stdio://`；`attach` 默认连接
Codex 数据目录下的 `app-server-control/app-server-control.sock`，可通过 `socket`
指定控制 socket，也可配置 `url` 与可选 `token`。Unix socket 上使用 WebSocket
握手与帧；CLI 的 `app-server proxy` 是原始字节通道，不能直接作为 JSONL 使用。
`codex_home` 可以指定本地 Codex 数据目录，`executable` 可以指定 Codex 二进制路径。
这些路径和命令只接受电脑端配置。手机新建对话时可以选择已有会话使用过的项目目录，
也可以选择个人目录。电脑端设置 `cwd` 可提供默认目录；设置 `projects` 列表则把
可新建项目限制在该列表，例如 `[{ "name": "Panecast", "cwd": "/path/to/panecast" }]`。
手机提交项目 ID，不能指定任意本地路径。

已有 socket 的来源示例：

```json
{
  "id": "codex-live",
  "type": "codex",
  "name": "Codex 实时会话",
  "mode": "attach",
  "socket": "/absolute/path/to/app-server-control.sock",
  "cwd": "/absolute/path/to/project"
}
```

**桌面 App 仅通过私有 stdio 运行时，hub 不会接管那条管道。** 新建一个 App Server
或共用历史目录，并不等于取得原桌面进程的实时任务。要在手机上操作桌面任务，
使用下文的桌面桥接。界面会持续标注模式。

Codex 接口按版本适配：当前支持 `thread/list`、`thread/read`、分页 turns、
`thread/resume`、`thread/start`、`turn/start`、`turn/steer`、`turn/interrupt`、
归档及本连接收到的命令/文件审批和用户提问。不支持的审批要求回到电脑处理。
历史分页不支持时仅对 `method_not_found` 回退到旧版 `thread/read`。
Codex 通知目前显示在会话界面；尚未接入终端 Inbox 或后台 APNs。

### 桌面 App 与手机操作同一个任务（实验性）

桥接启动器保留桌面 App 的原始 JSONL 交互和配置参数，让它启动的同一个 Codex
进程在私有 Unix socket 上接受 Panecast。只使用本机入口，不额外开放 TCP 端口。
App 退出时由桥接器关闭自己启动的进程；手机断开不关闭该进程。桥接优先使用桌面
App 自带的签名 Node 运行时，保留内置工具连接需要的进程签名链。
只有桌面 App 直接启动的 Codex 会创建该入口。终端或工具内部继承到启动覆盖点时，
会原样调用真实 CLI，不会占用桌面入口。带 `desktop_app` 的来源还会检查入口所属
进程，避免把独立 CLI 的历史服务误报为桌面实时服务。

```sh
panecast desktop prepare
```

默认检查 `/Applications/ChatGPT.app`，旧版路径可以传 `--app /Applications/Codex.app`。
准备步骤生成 `~/.cmuxremote/desktop/` 下的启动器、清单和 `source.json`，不重启 App、
不改写现有配置，也不会重复覆盖生成文件。

1. 等当前任务完成，正常退出桌面 App。已运行任务的内存状态不能中途无损迁移。
2. 打开生成的 `Launch Panecast Codex.command`。App 已运行时启动器会拒绝继续，不会强制退出。
3. 运行 `panecast desktop check`，确认连接成功并能列出已加载会话。网关会在一分钟内把
   `source.json` 自动加入来源，拥有全部权限。
4. 在桌面打开或发起任务；手机「来源 → Codex 桌面会话」会标出「正在运行 · 已连接」。
   点开后可以追加指令、停止任务、回应本连接收到的审批。

每个会话都会检查是否已加载在所连接的服务里。只有保存记录的会话会标为「已保存的历史」，
点开仅查看记录。用户可以明确点击「继续对话」在当前服务恢复已结束的会话，或点击
「从历史新建」分支为新会话。原生 Codex 若返回 `already has an active writer`，说明
原终端或服务仍持有这条对话，任务完成后也可能继续占用。网关会显示占用说明，并在
能确认且已授权时提供「去原终端继续」。正常关闭原会话后可重试恢复；也可以选择分支。
不会通过删除锁或终止原进程来接管它。

新客户端先显示本机已缓存的会话，再更新最新消息；向上滑自动续接历史，并提前读取下一段。
每次默认请求 10 轮，网关最多接受 20 轮；旧客户端仍按 5 轮读取。
手机默认折叠连续的工具调用，优先显示对话正文，点击摘要可展开查看。
进行中及失败的数量在摘要中显示，任务错误和等待回应的请求直接显示。
手机使用虚拟列表展示消息；工具输出和 diff 使用有长度上限的片段，
每轮保留最近 30 条工具记录，并明确显示截断或省略提示。用户消息和回复仍可按轮分页，
完整工具记录在电脑上查看。旧 relay 返回的大记录也会在客户端做格式检查和限量处理。

追加输入使用 `turn/steer`，收到接受回执后显示“已送达”，并通过 Codex 返回的消息
`clientId` 确认它已写入对话。模型通常在当前步骤结束后消费追加内容。历史刷新不会
覆盖刚收到的实时消息，旧历史里的 `inProgress` 不再作为当前任务依据。如果 Codex
明确拒绝追加并说明当前回合已结束，网关会把同一条输入作为下一轮发送一次；超时、
未知结果或任务 ID 不匹配时不会自动重发，手机保留草稿。

这条启动路径使用桌面包中现有的 `CODEX_CLI_PATH` 启动覆盖点，不属于官方承诺稳定的
桌面扩展 API。已在本机 ChatGPT 26.1027.51404 / 内置 Codex 0.166.0-alpha.5.1 上验证
真实桌面启动、通过公网 broker 读取会话列表和详情，以及签名运行时下的内置工具启动。
隔离集成测试使用同一真实 Codex 二进制和本地模拟模型，验证两个客户端共享同一运行
回合、追加指令、停止以及新会话读取。回退时退出 App 并按原方式打开，不再使用此启动器即可。

`npm run desktop -- wait-and-launch` 可在独立进程中等待 App 正常退出、启动并自检，
状态写入启动器目录中的 `pending-launch.json`，启动诊断写入 `desktop-startup.log`。
不要配置无限重启此一次性任务，否则用户正常退出 App 后它可能再次打开。

运行隔离集成测试（不会使用真实账号或发送请求到 OpenAI）：

```sh
PANECAST_TEST_CODEX=/absolute/path/to/codex npm test
```

官方协议：[Codex App Server](https://learn.chatgpt.com/docs/app-server)。

## 验证与常驻

`npm test` 验证真实隔离 tmux、cmux 协议模拟服务、Codex 协议模拟服务、统一手机
WebSocket、权限拒绝、来源隔离和撤销，不修改用户的日常会话。

常驻运行可使用 [tmux 指南](README.md) 中的 systemd 模板，把 `ExecStart` 改为：

```ini
ExecStart=/usr/bin/node src/hub/cli.mjs serve --config /home/USER/.cmuxremote/hub-relay.json
```

macOS 安装 `panecast` 命令后，可用 `panecast start` 设置登录后常驻，使用
`panecast status`、`panecast logs`、`panecast restart` 和 `panecast stop` 管理。
安装入口见 [下载页](https://ningzx.cn/panecast/)。hub 不改动现有 cmux launchd 服务。
