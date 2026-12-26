# DR2 管理后台的中文界面和 Panecast 入口

有 DR2 项目访问权限的管理员打开 `/projects` 后，可以从左栏或项目卡片进入用户管理。
窄屏下入口移到顶部。项目仍保留原名，搜索 Panecast、cmux DR2 或原名均可找到。
进入项目后，侧栏里显示「用户管理」，小屏幕可以点「菜单」展开侧栏。

`zh.js` 在浏览器本地翻译登录页、项目列表、概览、用户管理和设置等常用界面。
它按固定词表匹配已渲染的界面文案，不向第三方发送内容，不修改输入框的值、用户数据或配置。
用户表格只对时间、验证状态和登录方式列启用翻译。上游新文案需补入词表。

项目卡片和概览复用 Hexclave 登录会话的 `internal/metrics/user-counts`。
默认注册人数为总人数减去匿名人数，概览保留原有的匿名用户筛选。
登录用户切回页面时会重新读取。加载时显示省略号，读取失败显示破折号。
此改动不修改账号、项目名或权限，也不会同步 ClickHouse 中的其他分析数据。

## 构建与测试

在本目录下用 Bun 运行测试。构建时从 DR2 正在运行的 Hexclave 镜像取出三个文件。
`CMUX_ACCOUNT_PROJECT_ID` 使用对应 broker 的公开项目 UUID。构建无需口令或服务端密钥。

```sh
node --test counts.test.js
work=$(mktemp -d)
mkdir "$work/input"
for file in 327j6t4-o_wpr.js 26bqt_2xkn11_.js 1ai-srx1at8pm.js
do
  docker exec cmux-cloud-test-auth-1 cat "/app/apps/dashboard/.next/static/chunks/$file" > "$work/input/$file"
done
bun build.mjs "$work/input" "$work/site" "$CMUX_ACCOUNT_PROJECT_ID"
cat "$work/site/map.json"
```

脚本逐个校验上游文件的 SHA-256、替换位置和生成的 JS 语法。版本化文件名与原名等长，
以保留 Next.js 流式响应中的字节数。升级镜像后，若构建失败，先核对上游组件及接口。
第三方资源、构建产物和登录信息均不提交到仓库。

## 部署与回滚

1. 备份 `/opt/cmux-cloud-test/nginx-locations.conf` 和已有的定制配置。
   把 `map.json` 中列出的四个版本化 JS、`profile-zh.conf` 和 `locations.conf` 放入
   `/opt/cmux-cloud-test/panecast-dashboard/`。保留旧版本的 JS 和对应的静态资源规则，供已打开的页面使用。
2. 在 `nginx-locations.conf` 中保留原有的防沉迷配置和匿名注册限制，另引用一次
   `include /opt/cmux-cloud-test/panecast-dashboard/locations.conf;`。
   用户详情的正则路由优先于新的项目路径前缀，需同步使用[用户详情页配置](../README.md)，其中包含 `profile-*.conf` 的引用。
   执行 `nginx -t && systemctl reload nginx`。
3. 登录后在宽屏和窄屏验证项目入口、菜单和概览。对照 Users 列表核对人数，
   从列表进入用户详情，确认「Panecast 防沉迷」仍可见。验证登录页和其他项目未加载定制的导航脚本。
4. 如需回滚，恢复备份的 Nginx 配置并重新执行检查和加载命令。无需重启账号服务或变更数据库。
