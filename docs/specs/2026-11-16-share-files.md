# 分享窗口的文件：取回和发送

状态：已实现（2026-11-17）。用法见 `relay-tmux/SHARE.md`，服务端见 `broker/README.md`。

## 要解决的问题

访客通过分享密钥只能看到终端，看不到 Claude 改出来的文件，也没法把自己的文件交进去。

## 方案

像微信发文件一样。

- **取回**：Claude 写出的文件出现在输入框上方，点一下就用访客自己设备上的应用（WPS、预览、浏览器）打开。Panecast 不做查看器，也不做同步。
- **发送**：访客把文件拖进输入框，文件存进分享目录。

做过、放弃的方向：
- 自己做预览器：版式不如 WPS，工作量大。
- 本地同步文件夹：删除和冲突难处理，手机做不了。
- 远程控制主人的 WPS：等于交出整台电脑。

## 流程

1. 访客的客户端每 4 秒调一次 `share.files.list`，拿到分享目录里的文件，按修改时间排序。
2. 访客点一个文件，客户端调 `share.file.link {path}`。
3. 网关在分享目录里安全地打开这个文件，计算 sha256。
4. 网关向 broker 申请票据：`POST /v1/relay/files`，用 relay 令牌认证。
5. 网关把文件 PUT 到中转服务，然后把下载链接返回给访客。
6. 访客打开链接：
   - Mac 桌面版：下载到「下载/Panecast」，加隔离标记，用默认应用打开。
   - 手机和网页：交给系统或浏览器打开。
7. 访客发送文件时用已有的 `file.upload`：访客会话把文件以新文件名写进分享目录（`O_CREAT|O_EXCL|O_NOFOLLOW`），不写子目录。

同一版本的文件在链接还剩 10 分钟以上时复用，不重复上传。

### 文件树（2026-12-05）

桌面版右侧的文件树一次只读一个文件夹：`share.dir.list {path}`，`path` 相对分享目录，空字符串是分享目录本身。返回 `{path, entries: [{name, directory, size?, mtime_ms?}], truncated}`，文件夹在前，最多 500 项。

- 和平铺列表一样，不列隐藏项、链接、`node_modules`、`__pycache__`。
- 路径里任何一级是链接，即使指向分享目录里面，也一律拒绝。
- 文件夹用 `O_DIRECTORY|O_NOFOLLOW` 打开，读完后再 realpath 一次，并核对 (dev, ino)。

预览用 `share.file.read {path}`：和下载链接一样的检查（不跟随链接、拒绝隐藏路径和多个硬链接），返回和 `project.read` 同样的 `{name, path, mime_type, size, data_base64, text?}`，最大 4 MB；UTF-8 文本（512 KB 以内）带 `text`。更大的文件走下载链接。`relay.info` 的 `share.files.read: true` 表示支持。

`relay.info` 的 `share.files.tree: true` 表示网关支持这个方法。旧网关上，客户端改用 `share.files.list` 的平铺列表自己拼出树。访客仍然不能调用 `project.*`：分享工作区里的终端，工作目录可能在分享目录外面。

## 中转服务器

放在 nzx2，不用 COS 也不走 ningzx.cn。实测下载速度：

| 位置 | 下载速度 |
|---|---|
| nzx2 | 约 2.5 MB/s |
| ningzx.cn | 约 0.55 MB/s |
| COS | 约 7.7 MB/s |

- nzx2 上还跑着正式服务，所以所有下载合计限速 2 MiB/s。
- 链接 1 小时有效，文件保存 2 小时。
- 文件留在自己的服务器上，不经过第三方云存储。

## 安全

- **读文件**：先 realpath，检查结果在目录内；打开时加 `O_NOFOLLOW` 和 `O_NONBLOCK`，防止 FIFO 卡住网关；打开后再 realpath 一次，并核对 (dev, ino)；`nlink > 1` 的文件拒绝，防止把目录外的文件硬链接进来；隐藏路径拒绝。
- **中转服务只认签名**：上传票据固定了文件的名字、类型、大小和 sha256。HTML 和 SVG 只作为附件下载；除 PDF 外的响应都带 `CSP sandbox`。
- **桌面版**：只接受 HTTPS 链接；只有文档和图片类型直接打开，其他类型只在 Finder 里显示。

## 之后

- 对话模式里，按轮显示这一轮改过的文件。
- 手机版要先支持分享密钥。
- 同一局域网时直连。
