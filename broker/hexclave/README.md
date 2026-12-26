# DR2 用户详情页的 Panecast 防沉迷设置

登录 Hexclave 管理后台，打开 DR2 项目的「用户管理」，点开一个用户，选择「Panecast 防沉迷」。
默认关闭。点击「使用北京时间 00:00–06:00」自动填入每日时段并打开开关。也可自行修改时间和时区。
可以给每个账号填写一句单独的提醒，最多 48 个字符。留空时仅显示系统提示和恢复时间。
核对聊天提示预览，点击「保存设置」后生效。
已开启的账号可以单独临时放行 30 分钟，也可以提前结束放行。放行不会修改每日时段。

## 生效范围

- 同一 Hexclave 用户通过账号访问任一已绑定电脑时，所有配置为同一项目且支持此功能的
  broker 都执行相同规则。其他账号不受影响，电脑上的终端和任务保持运行。
- 本机、局域网和 Tailscale 直连不经过 broker。独立设备凭据、分享密钥及访客任务没有
  当前登录账号的身份，也不受这个开关限制。设置不修改 cmux DR2 本身的登录、推送偏好或本地缓存。
- 管理页面复用 Hexclave 的 `ServerUser.setServerMetadata`，仅写入登录管理员所选用户的
  `server_metadata.panecast_access_hours`，保留其余服务器元数据。没有在浏览器引入服务器密钥。
  同一用户的 Metadata 页与本页都更新元数据，避免在两个页面同时保存。
- broker 只信任账号服务通过服务器接口返回的内容。开始时间包含，结束时间不包含，支持跨午夜，
  起止时间必须不同。时钟使用服务器当前时间和配置的 IANA 时区。临时放行截止时间是 Unix 毫秒。
  一条已开启的规则示例如下。

```json
{
  "panecast_access_hours": {
    "enabled": true,
    "start": "00:00",
    "end": "06:00",
    "time_zone": "Asia/Shanghai",
    "allow_until": 0,
    "reminder": "早点休息"
  }
}
```

在线账号通常每 15 秒读取一次规则。同一用户的连接共用一次读取。闲置连接每秒检查一次，
两个方向的消息转发前也检查时段。到点关闭远程会话，关闭码为 4423，登录令牌保留。
限制期间，重新认证的 `cmuxremote.v1` 客户端只接收 `account.access_hours` 通知和带恢复时间的
`panecast_access_hours` 错误。该连接不分配电脑会话，不转发或排队任何操作。
用户临时放行或时段结束时，通知连接关闭，客户端重新鉴权连接。其他协议的升级请求仍返回 HTTP 423。
旧版可能把提示放在「发送未确认」后面。新版在本地保留草稿并显示未发送。
账号服务临时不可用时沿用缓存的最后有效规则。
未能读取过有效规则时返回 503，待服务恢复后自动重试。无活动连接的缓存数分钟后回收。

## 构建与部署

DR2 使用[固定版本的 Hexclave](https://github.com/hexclave/hexclave/tree/34561765a0ea9a1aabadb39c5bca6d57ab1d6c83)。
官方镜像预编译了 Dashboard。这里把 JSX 编译进该版本用户详情页的原生标签栏。
构建脚本校验上游文件的 SHA-256，仅适配这个版本，不重新打包账号服务。
构建输入和产物放在仓库外，不提交第三方 bundle。

在能访问 Docker 部署的机器上取出原始文件，用 Bun 构建。项目 ID 使用该 broker 的公开
`CMUX_ACCOUNT_PROJECT_ID`，不需要管理员口令或服务器密钥。

```sh
work=$(mktemp -d)
docker exec cmux-cloud-test-auth-1 cat /app/apps/dashboard/.next/static/chunks/2l5gl6fuxr4tl.js > "$work/user.js"
bun broker/hexclave/build.mjs "$work/user.js" "$work/site" "$CMUX_ACCOUNT_PROJECT_ID"
```

1. 更新 broker 代码，逐个重启服务，确认各自的 `/v1/health` 返回 `account_access_hours`、`account_access_notices` 和 `account_custom_reminders` 均为真。
   用 `cd broker && npm test` 可在本机验证访问时段和账户隔离。
2. 在 DR2 账号服务器备份原来的 Nginx 配置。将生成的版本化 JS 和 `locations.conf`
   放到 `/opt/cmux-cloud-test/panecast-hours/`。在 `/opt/cmux-cloud-test/nginx-locations.conf` 中
   引用一次 `include /opt/cmux-cloud-test/panecast-hours/locations.conf;`。
   保留原有匿名注册禁用规则。运行 `nginx -t && systemctl reload nginx`。
3. 如需中文后台，配合[后台导航和中文界面](dashboard/README.md)生成的配置。检查用户列表可直接打开。进入用户详情和刷新详情页两种操作都应显示新标签。
   生成的配置通过 Nginx sub_filter 在指定项目的用户详情 HTML 与 Next.js 组件响应里
   引用新资源。只匹配带用户 ID 的路径，避免给 Users 列表附加尾斜杠。
4. 回滚页面时恢复原 Nginx 配置并重新检查和加载。隐藏标签不会关闭已经保存的规则。
   若要撤销限制，先在后台关闭并保存，或从该用户的 Server Metadata 中删除此字段。

升级 Hexclave 时，复核 `apps/dashboard/src/app/(main)/(protected)/projects/[projectId]/users/[userId]/page-client.tsx`
中的 `USER_PAGE_TABS`、`UserPage` 和服务器元数据接口。新版资源名称变更时，原版页面会继续工作，
需要重新适配标签入口。若从源码构建，可在该文件引入组件，将 `panecast` 标签限定到 DR2 项目，
在选中时渲染 `<PanecastAccessHours key={user.id} React={React} Button={Button} user={user} />`。
