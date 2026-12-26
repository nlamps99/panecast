// The self-hosted Hexclave UI has no dashboard locale selector. Translate
// interface labels locally, never send page contents to a translation service.
(() => {
  'use strict';
  const labels = new Map();
  const add = pairs => { for (const [en, zh] of Object.entries(pairs)) labels.set(en, zh); };
  add({
    'Docs':'文档','Documentation':'文档','Home':'首页','Privacy policy':'隐私政策','Privacy Policy':'隐私政策',
    'Cookie policy':'Cookie 政策','Terms & conditions':'使用条款','Terms of Service':'服务条款',
    'Toggle theme':'切换明暗主题','Light':'浅色','Dark':'深色','System':'跟随系统',
    'Sign in to your account':'登录管理后台','Sign in':'登录','Sign In':'登录','Sign out':'退出登录',
    'Sign up':'注册','Sign Up':'注册','Sign-up':'注册','Sign in with Google':'使用 Google 登录',
    'By signing in, you agree to the':'登录即表示你同意','and':'和','Forgot password?':'忘记密码？',
    'Forgot Password':'找回密码','Forgot your password?':'忘记密码？','Reset password':'重置密码',
    'Reset Password':'重置密码','Send reset email':'发送重置邮件','Back to sign in':'返回登录',
    'Send Email':'发送邮件','Continue':'继续','Password':'密码','Show password':'显示密码','Hide password':'隐藏密码',
    'New password':'新密码','Confirm password':'确认密码','Current password':'当前密码','Change password':'修改密码',
    'Email':'邮箱','E-mail':'邮箱','Email address':'邮箱地址','Email Address':'邮箱地址','Enter your email':'请输入邮箱',
    'Please enter a valid email address':'请输入有效的邮箱地址','Please enter your password':'请输入密码',
    'Incorrect email or password':'邮箱或密码错误','Email or password is incorrect.':'邮箱或密码错误。',
    'Invalid email or password':'邮箱或密码错误','Invalid credentials':'登录信息不正确','to continue to':'继续前往',
    'Account settings':'账号设置','Account Settings':'账号设置','Select account':'选择账号','Profile':'个人资料',
    'Administrator (created by seed script)':'管理员','Account':'账号','Security':'安全','Preferences':'偏好设置',
    'Sessions':'登录会话','Current session':'当前会话','Other sessions':'其他会话','Sign out of all devices':'退出所有设备',
    'Home page':'首页','Settings':'设置','Personal information':'个人信息','Personal Information':'个人信息',
    'Projects':'项目列表','All projects':'全部项目','All Projects':'全部项目','Project':'项目','Project name':'项目名称',
    'Search project name':'搜索项目名称','Create Project':'创建项目','Create project':'创建项目','New Project':'新建项目',
    'Meet the new Hexclave dashboard':'新版 Hexclave 管理后台','The dashboard you\'re using will remain available at':'当前版本仍可在此访问',
    'Try the new dashboard':'体验新版后台','Sort by':'排序方式','recency':'最近访问','name':'名称','Name':'名称',
    'Most recent':'最近访问','Recently accessed':'最近访问','Recently created':'最近创建','Alphabetical':'按名称',
    'Internal Team':'内部团队','Invite teammates to Internal Team':'邀请内部团队成员',
    'Development Environment Project':'开发环境项目','Seeded project for debugging development-environment dashboard behavior.':'系统预置的开发调试项目。',
    'Hexclave Dashboard':'Hexclave 管理后台',"Hexclave's admin dashboard":'Hexclave 系统管理项目',
    'total users':'用户总数','· 30d signups':'· 近 30 天注册','30d signups':'近 30 天注册','No projects found':'未找到项目',
    'Control Center':'控制中心','Overview':'项目概览','用户管理 · Users':'用户管理','Users':'用户管理','Dashboards':'数据看板',
    'My Apps':'已安装应用','Authentication':'身份验证','Auth Methods':'登录方式','Sign-up Rules':'注册规则',
    'Emails':'邮件','Sent':'已发送','Drafts':'草稿箱','Templates':'模板','Email Settings':'邮件设置',
    'Install apps':'安装应用','Explore Apps':'应用中心','Project Settings':'项目设置','General':'常规',
    'Billing & Usage':'账单与用量','Secrets':'密钥管理','Project Keys':'项目密钥','Trusted Domains':'可信域名',
    'Sidebar menu':'打开菜单','Close sidebar':'收起侧栏','Open sidebar':'展开侧栏','Collapse sidebar':'收起侧栏',
    'Search':'搜索','Search…':'搜索…','Search...':'搜索…','Create':'创建','Sort':'排序','Filters':'筛选',
    'Filter':'筛选','Filter by':'筛选条件','Clear':'清除','Clear filters':'清除筛选','Reset':'重置',
    'All':'全部','Custom':'自定义','Date range':'日期范围','Today':'今天','Yesterday':'昨天','Last 7 days':'近 7 天',
    'Last 30 days':'近 30 天','Last 24 hours':'近 24 小时','1d':'1 天','7d':'7 天','30d':'30 天','90d':'90 天',
    '1h':'1 小时','24h':'24 小时','Actions':'操作','Edit':'编辑','View':'查看','Save':'保存','Delete':'删除',
    'Cancel':'取消','Confirm':'确认','Apply':'应用','Remove':'移除','Add':'添加','OK':'确定','Back':'返回','Next':'下一页',
    'Previous':'上一页','Close':'关闭','Copy':'复制','Copied':'已复制','Copied!':'已复制','Copy to clipboard':'复制到剪贴板',
    'Refresh':'刷新','Try again':'重试','Retry':'重试','Loading...':'加载中…','Loading…':'加载中…',
    'Saving...':'保存中…','No data':'暂无数据','No results':'暂无结果','No results found':'无匹配结果','No results found.':'无匹配结果。',
    'Show more':'显示更多','Show less':'收起','Learn more':'了解详情','Yes':'是','No':'否','None':'无',
    'Enabled':'已启用','Disabled':'未启用','Enable':'启用','Disable':'停用','Required':'必填','Optional':'选填',
    'Save changes':'保存更改','Save Changes':'保存更改','Discard':'放弃修改','Discard changes':'放弃修改',
    'Unsaved changes':'有未保存的更改','Warning':'注意','Error':'错误','Success':'成功','Status':'状态',
    'Time':'时间','Date':'日期','Total':'合计','Total:':'总数','Type':'类型','Description':'说明','Details':'详情',
    'New':'新增','Current':'当前','Active':'活跃','Inactive':'不活跃','Default':'默认','More':'更多','Export':'导出',
    'Error checking version, please make sure you\'re connected to the internet. See the console for more details. TypeError: Failed to fetch':'暂时无法检查 Hexclave 版本，请稍后重试。',
  });
  add({
    'Create User':'创建用户','Create user':'创建用户','User':'用户','User ID':'用户 ID','Copy user ID':'复制用户 ID',
    'User actions':'用户操作','User list filter':'筛选用户','Search users':'搜索用户','Search users...':'搜索用户…','Columns':'显示列',
    'No users found':'未找到用户','No users':'暂无用户','No users yet':'暂无用户','New Sign-ups':'新增注册',
    'New Sign-Ups':'新增注册','Daily Active Users':'日活跃用户','Returning User Rate':'用户回访率','Total Users':'用户总数',
    'last 7 days':'近 7 天','today vs 7d avg':'今天与近 7 天均值相比','this week':'本周','Exclude by Email':'按邮箱排除',
    'Exclude email domains':'排除邮箱域名','Signups':'注册人数','Sign-ups':'注册人数','Sign-Ups':'注册人数',
    'Email Verified':'邮箱已验证','Email verified':'邮箱已验证','Last active':'最近活跃','Last Active':'最近活跃',
    'Auth methods':'登录方式','Signed up':'注册时间','Signed up at':'注册日期','Created at':'创建时间','Last seen':'最近在线',
    'Primary email':'主邮箱','Primary Email':'主邮箱','Display name':'显示名称','Display Name':'显示名称',
    'Email verification':'邮箱验证','Verified':'已验证','Unverified':'未验证','Not verified':'未验证','Anonymous':'匿名用户',
    'Anonymous users':'匿名用户','Include anonymous users':'包括匿名用户','Registered users':'注册用户','Restricted':'已限制',
    '2-factor auth':'双重验证','Two-factor authentication':'双重验证','Multi-factor authentication':'多重验证',
    'Metadata':'元数据','Server Metadata':'服务器元数据','Client Metadata':'客户端元数据','Client Read-Only Metadata':'客户端只读元数据',
    'Server metadata':'服务器元数据','Client metadata':'客户端元数据','Client read-only metadata':'客户端只读元数据',
    'Contact Channels':'联系方式','Add E-mail':'添加邮箱','Add Email':'添加邮箱','OAuth Providers':'第三方登录',
    'Add Provider':'添加登录方式','No OAuth providers connected':'未绑定第三方登录','External authentication':'外部身份验证',
    'No external authentication providers':'暂无外部身份验证服务','Fraud':'风险控制','Restrict user':'限制用户（风控）',
    'Restrict User':'限制用户（风控）','Unrestrict user':'解除账号限制','Manual restriction':'手动限制',
    'Not restricted':'未限制','Risk score: bot':'机器人风险评分','Risk score: free trial abuse':'试用滥用风险评分',
    'Sign-up country code':'注册国家或地区代码','Activity':'活动记录','User details':'用户详情','User Details':'用户详情',
    'User information':'用户信息','Edit user':'编辑用户','Delete user':'删除用户','Delete User':'删除用户',
    'Impersonate user':'以此用户身份登录','Impersonate':'以此用户身份登录','Revoke all sessions':'撤销全部登录会话',
    'Send password reset email':'发送密码重置邮件','Set password':'设置密码','Set Password':'设置密码',
    'Primary':'主要','Make primary':'设为主邮箱','Mark as verified':'标记为已验证','Verify':'验证',
    'Never':'从未','just now':'刚刚','a few seconds ago':'几秒前','No activity':'暂无活动','No events':'暂无事件',
    'Pages / Visitor':'人均浏览页数','avg in period':'时段平均值','Monthly Active Users':'月活跃用户',
    'Total Emails Sent':'累计发送邮件','all time':'累计','Avg. Session Time':'平均会话时长','in period':'所选时段',
    'Live':'实时','Idle':'空闲','Visitors':'访客','Revenue':'收入','Quick Access':'快捷入口','Explore':'探索',
    'Daily Sign-Ups':'每日注册','Recent Sign-Ups':'最近注册','Emails Sent':'已发送邮件','Recent Emails':'最近邮件',
    'Delivered':'已送达','Sending':'发送中','Email Delivery':'邮件投递','No email data':'暂无邮件数据',
    'Bounce Rate':'退信率','Click Rate':'点击率','Top Referrers':'主要访问来源','in Explore Apps to track':'在应用中心跟踪',
    'referrer metrics':'来源指标','Open Explore Apps':'打开应用中心','Top Regions':'主要地区','No region data':'暂无地区数据',
    'Top Browsers':'常用浏览器','No browser data':'暂无浏览器数据','Operating Systems':'操作系统','No OS data':'暂无系统数据',
    'Devices':'设备','No device data':'暂无设备数据','Day':'日','Week':'周','Month':'月','Year':'年','Hourly':'每小时',
    'Daily':'每日','Weekly':'每周','Monthly':'每月','Unique Visitors':'独立访客','Page Views':'浏览量',
    'Custom Dashboards':'自定义看板','Custom Dashboards for your project':'为当前项目配置数据看板',
    'New Dashboard':'新建看板','No dashboards yet':'暂无看板','Create a dashboard from the command palette (':'可通过命令面板（',
    ') or click "New Dashboard" above.':'）或点击上方的「新建看板」进行创建。',
  });
  add({
    "Configure how users can sign in to your app": "配置用户登录应用的方式",
    "Sign-in methods": "登录方式",
    "Each method below is independently toggleable": "每种方式均可单独开启或关闭",
    "Email/password authentication": "邮箱和密码登录",
    "Classic email + password credentials.": "使用邮箱和密码进行身份验证。",
    "Magic link (Email OTP)": "邮件登录链接或验证码",
    "One-time codes delivered by email.": "通过邮件发送一次性验证码。",
    "Passkey": "通行密钥",
    "Phishing-resistant device-bound credentials.": "使用绑定设备的凭据抵御网络钓鱼。",
    "SSO Providers": "单点登录服务",
    "No SSO providers enabled. Add one to let users sign in with their existing accounts.": "尚未启用单点登录。添加服务后，用户可使用已有账号登录。",
    "Add SSO providers": "添加单点登录服务",
    "Add Custom OIDC": "添加自定义 OIDC",
    "Live preview": "实时预览",
    "Account creation policies for new users": "新用户注册策略",
    "Allow new user sign-ups": "允许新用户注册",
    "Existing users can still sign in when sign-up is disabled. You can always create new accounts manually via the dashboard.": "关闭注册后，已有用户仍可登录。你可以随时通过后台手动创建账号。",
    "Require email verification": "要求验证邮箱",
    "Users must verify their primary email before they can use your application. Unverified users will be restricted.": "用户必须先验证主邮箱才能使用应用。",
    "Same-email social login policy": "相同邮箱的第三方登录策略",
    "Determines what happens when a user uses a new social login provider with an email that's already connected to an account": "指定用户采用新的第三方登录方式且邮箱已绑定账号时的处理方式。",
    "Link accounts": "关联账号",
    "User deletion": "删除账号",
    "Self-service account removal": "用户自主注销账号",
    "Allow users to delete their own accounts on the client-side": "允许用户在客户端删除自己的账号",
    "A delete button will also be added to the account settings page.": "账号设置页面也会显示删除按钮。",
    "Create rules to control who can sign up. Rules are evaluated in order from top to bottom.": "通过规则控制注册资格。系统从上到下依次检查规则。",
    "Add rule": "添加规则",
    "No rules yet": "暂无规则",
    "Define rules to gate who can sign up": "设置注册条件",
    "Rules are evaluated top-to-bottom. The first matching rule decides the outcome.": "从上到下检查规则，采用第一条匹配规则的处理方式。",
    "Add your first rule": "添加第一条规则",
    "If no rules match →": "没有匹配规则时 →",
    "Allow sign-up": "允许注册",
    "Allow": "允许",
    "Recent triggers": "最近触发记录",
    "Across all sign-up rules": "所有注册规则的记录",
    "All rules": "全部规则",
    "All actions": "全部操作",
    "Test rules": "测试规则",
    "Try sample sign-ups without touching the live flow": "模拟注册，不影响线上流程",
    "Run a simulated sign-up against your current ruleset and see the outcome.": "使用当前规则模拟注册，查看处理结果。",
    "Open tester": "打开测试工具",
    "View email logs and domain reputation": "查看邮件日志和域名信誉",
    "Email Log": "邮件日志",
    "Group by template/draft": "按模板或草稿分组",
    "List all": "列出全部",
    "Recipient": "收件人",
    "Subject": "主题",
    "Domain Reputation": "域名信誉",
    "Email Capacity": "发送额度",
    "Hexclave automatically buffers your emails as your domain warms up.": "域名预热期间，Hexclave 会自动将邮件排队发送。",
    "Temporarily increase capacity": "临时提高额度",
    "Spam Complaint": "垃圾邮件投诉",
    "Email Drafts": "邮件草稿",
    "Create, edit, and send email drafts": "创建、编辑和发送邮件草稿",
    "New Draft": "新建草稿",
    "Compose and manage your email drafts": "撰写和管理邮件草稿",
    "Active Drafts": "当前草稿",
    "Using shared email server": "正在使用共享邮件服务器",
    "Configure a custom SMTP server to send manual emails. You can still create and edit drafts.": "手动发邮件需配置自定义 SMTP 服务器。目前仍可创建和编辑草稿。",
    "No drafts yet": "暂无草稿",
    "Create your first email draft to start composing messages": "创建第一封邮件草稿",
    "Email Templates": "邮件模板",
    "Customize the emails sent to your users": "自定义发送给用户的邮件",
    "New Template": "新建模板",
    "You are using a shared email server. If you want to customize the email templates, you need to configure a custom SMTP server.": "正在使用共享邮件服务器。自定义模板需要配置自己的 SMTP 服务器。",
    "Email Verification": "邮箱验证",
    "Edit Template": "编辑模板",
    "Password Reset": "重置密码",
    "Magic Link/OTP": "登录链接或一次性验证码",
    "Team Invitation": "团队邀请",
    "Sign In Invitation": "登录邀请",
    "Payment Receipt": "付款收据",
    "Payment Failed": "付款失败",
    "Trial Ending Soon": "试用即将结束",
    "Configure email server and themes": "配置邮件服务器和主题",
    "Theme Settings": "主题设置",
    "Manage Themes": "管理主题",
    "Loading preview...": "正在加载预览…",
    "Active:": "当前主题",
    "Default Light": "默认浅色",
    "Email Server": "邮件服务器",
    "Stack Shared": "Stack 共享服务",
    "Only default emails — no custom templates, themes, or sender identity.": "仅支持默认邮件，无法自定义模板、主题或发件人。",
    "Managed Domain": "托管域名",
    "Bring your own domain. You add DNS records; we handle signing & delivery.": "使用自己的域名。你添加 DNS 记录，系统负责签名和投递。",
    "Connect a Resend account with an API key.": "使用 API 密钥连接 Resend 账号。",
    "Custom SMTP": "自定义 SMTP",
    "SendGrid, Postmark, AWS SES — any SMTP.": "支持 SendGrid、Postmark、AWS SES 等 SMTP 服务。",
    "On the shared server you can only send Stack's default emails. Custom templates, themes, and sender identity require your own provider.": "共享服务器仅允许发送默认邮件。自定义模板、主题或发件人需要配置自己的邮件服务。",
    "Apps": "应用",
    "Extend your project with powerful features and integrations": "通过功能扩展和第三方集成增强项目",
    "All Apps": "全部应用",
    "Installed": "已安装",
    "Developer": "开发工具",
    "Integrations": "第三方集成",
    "Advanced": "高级",
    "User sign-in and account management": "用户登录和账号管理",
    "Email template configuration and management": "配置和管理邮件模板",
    "Fraud Protection": "防欺诈",
    "Protect your project from fraud and abuse": "防范欺诈与滥用",
    "Analytics": "数据分析",
    "View and explore analytics data": "查看和分析项目数据",
    "API Keys": "API 密钥",
    "API key generation and management": "创建和管理 API 密钥",
    "Better Auth Integration": "集成 Better Auth",
    "Use Better Auth sessions to authenticate Hexclave users": "使用 Better Auth 会话验证 Hexclave 用户",
    "Beta": "测试版",
    "Clerk Integration": "集成 Clerk",
    "Use Clerk sessions to authenticate Hexclave users": "使用 Clerk 会话验证 Hexclave 用户",
    "Clickmaps": "点击热力图",
    "Visualize where users click across your app": "查看应用中的点击分布",
    "Data Vault": "数据保险库",
    "Secure storage for sensitive user data": "安全存储用户敏感数据",
    "Launch Checklist": "上线检查清单",
    "Pre-launch verification and readiness checks": "上线前的验证与检查",
    "Payments": "支付",
    "Payment processing and subscription management": "支付处理和订阅管理",
    "RBAC": "角色权限",
    "Role-based access control and permissions": "按角色管理访问权限",
    "Session Replays": "会话回放",
    "Watch real user sessions to understand how people use your app": "通过实际会话了解用户的使用方式",
    "Teams": "团队",
    "Team collaboration and management": "团队协作和管理",
    "Vercel Integration": "集成 Vercel",
    "Deploy your Hexclave project to Vercel": "将 Hexclave 项目部署至 Vercel",
    "Webhooks": "网络钩子",
    "Real-time event notifications and integrations": "实时事件通知和集成",
    "WorkOS Integration": "集成 WorkOS",
    "Use WorkOS AuthKit sessions to authenticate Hexclave users": "使用 WorkOS AuthKit 会话验证用户",
    "Manage your project": "管理项目",
    "Project Information": "项目信息",
    "Core identifiers and verification URLs for this project.": "项目标识和验证地址。",
    "Project ID": "项目 ID",
    "Looking for project API keys? Head over to the": "查找项目 API 密钥，请前往",
    "page.": "页面。",
    "JWKS URLs": "JWKS 地址",
    "More info about JWKS URLs": "了解 JWKS 地址",
    "Standard": "标准",
    "+ Restricted": "含受限账号",
    "Info about restricted JWKS": "了解受限账号 JWKS",
    "+ Anonymous": "含匿名账号",
    "Info about anonymous JWKS": "了解匿名账号 JWKS",
    "Project Details": "项目详情",
    "Display metadata shown to your users.": "展示给用户的项目信息。",
    "The display name and description may be publicly visible to the users of your app.": "应用用户可能看到展示名称和说明。",
    "Project Logo": "项目标志",
    "Configure branding assets for light and dark themes.": "配置浅色和深色主题的品牌图片。",
    "Logo": "标志",
    "Upload a logo for your project. Recommended size: 200x200px": "上传项目标志，建议使用 200 × 200 像素。",
    "Full Logo": "完整标志",
    "Upload a full logo with text. Recommended size: At least 100px tall, landscape format": "上传带文字的横向标志，建议高度至少 100 像素。",
    "Logo (Dark Mode)": "深色模式标志",
    "Upload a dark mode version of your logo. Recommended size: 200x200px": "建议使用 200 × 200 像素的深色主题标志。",
    "Full Logo (Dark Mode)": "深色模式完整标志",
    "Upload a dark mode version of your full logo. Recommended size: At least 100px tall, landscape format": "上传带文字的深色横向标志，建议高度至少 100 像素。",
    "Logo images will be displayed in your application (e.g. login page) and emails. The logo should be a square image, while the full logo can include text and be wider.": "标志将显示在登录页等应用界面和邮件中。普通标志应为正方形，完整标志可以带文字并采用横向布局。",
    "Project Access": "项目访问权限",
    "See who can manage this project and transfer ownership if needed.": "查看管理人员，按需转移项目所有权。",
    "Everyone in this team can access and manage the project.": "团队所有成员均可访问和管理本项目。",
    "Team members": "团队成员",
    "Manage team members": "管理团队成员",
    "Invite new people or adjust roles in the team settings page.": "在团队设置中邀请成员或调整角色。",
    "Transfer to a different team": "转移到其他团队",
    "Select a team": "选择团队",
    "Transfer": "转移",
    "Production mode": "生产模式",
    "Production mode disallows development shortcuts considered unsafe for production.": "生产模式会禁用仅适合开发环境的便捷功能。",
    "Enable production mode": "启用生产模式",
    "Configuration not ready for production": "当前配置尚不适用于生产环境",
    "Please fix the following issues:": "请先解决以下问题",
    "Localhost is not allowed in production mode, turn off 'Allow localhost' in project settings": "生产模式不允许使用本地地址，请在项目设置中关闭允许 localhost 的选项。",
    "show configuration": "查看配置",
    "Configuration Source": "配置来源",
    "Manage where your project configuration is managed from.": "选择项目配置的管理方式。",
    "Danger Zone": "危险操作",
    "Irreversible and destructive actions.": "以下操作将造成无法撤销的更改。",
    "Once you delete a project, there is no going back. All data will be permanently removed.": "删除项目后，所有数据都将永久移除，无法恢复。",
    "Delete Project": "删除项目",
    "Domains": "域名",
    "Trusted domains": "可信域名",
    "Features that will redirect to your app, such as SSO and e-mail verification, will refuse to redirect to domains other than the ones listed here. Please make sure that you trust all domains listed here, as they can be used to access user data.": "单点登录、邮箱验证等功能只允许跳转到此列表中的域名。这些域名可能接触用户数据，请确保它们可信。",
    "Domain": "域名",
    "Add new domain": "添加域名",
    "Development settings": "开发设置",
    "Allow all localhost callbacks for development": "开发环境允许所有本地回调",
    "When enabled, allow access from all localhost URLs by default. This makes development easier but": "开启后默认允许来自所有 localhost 地址的访问，方便本地开发。",
    "should be disabled in production.": "生产环境应关闭此选项。"
  });
  add({
    'Dashboard':'管理后台','Signed Up At':'注册时间','Password sign-in':'密码登录','Risk and Geo':'风险与地区',
    'Use metadata to store a custom JSON object on the':'使用元数据为以下对象保存自定义 JSON 数据',
    'user.':'用户。','user':'用户','Learn more in the docs':'查看相关文档','Client':'客户端','Revert':'还原',
    'Client Read-Only':'客户端只读','Server':'服务器','Email/password':'邮箱和密码',
    'Email and password':'邮箱和密码','Email verification required':'需要验证邮箱','Confirm Password':'确认密码',
    'Create a user':'创建用户','Create a new user':'创建新用户','Create a new user manually':'手动创建新用户',
    'User Settings':'用户设置','Find a user':'查找用户','Sign-in Methods':'登录方式','Search by email':'按邮箱搜索',
    'Edit display name':'编辑显示名称','No display name':'未设置显示名称','Set as primary':'设为主要联系方式',
    'Edit metadata':'编辑元数据','Save metadata':'保存元数据','User Metadata':'用户元数据','View user':'查看用户',
    'Copy ID':'复制 ID','Copy email':'复制邮箱','Copy User ID':'复制用户 ID','Copy API Key':'复制 API 密钥',
    'API keys':'API 密钥','New API Key':'新建 API 密钥','New Project Key':'新建项目密钥','Expires':'过期时间',
    'Expiration':'有效期','Expires at':'过期时间','Created':'创建时间','Last used':'最近使用','Revoke':'撤销',
    'Client Key':'客户端密钥','Server Key':'服务端密钥','Publishable Client Key':'客户端公开密钥',
    'Secret Server Key':'服务端私密密钥','Super Secret Admin Key':'管理员私密密钥','New Secret':'新建密钥',
    'No secrets yet':'暂无密钥','Value':'值','Key':'密钥','Install':'安装','Uninstall':'卸载',
    'Team Settings':'团队设置','Team settings':'团队设置','Members':'成员','Invite':'邀请','Invite members':'邀请成员',
    'Invite Members':'邀请成员','Create Team':'创建团队','Personal Team':'个人团队','Role':'角色','Owner':'所有者',
    'Manage':'管理','Team':'团队','Last updated':'最近更新','Usage':'用量','Billing':'账单','Plan':'套餐',
    'Free':'免费','Upgrade':'升级','Search apps...':'搜索应用…','Command palette':'命令面板','More actions':'更多操作',
    'Open menu':'打开菜单','Open Menu':'打开菜单','Menu':'菜单','Select columns':'选择显示列','Download CSV':'下载 CSV',
    'Export CSV':'导出 CSV','Add filter':'添加筛选条件','No filters':'无筛选条件','Ascending':'升序','Descending':'降序',
    'Include Anonymous':'包括匿名用户','Include Anonymous Users':'包括匿名用户','All users':'全部用户',
    'Show all':'显示全部','Close menu':'关闭菜单','Last 24h':'近 24 小时','Unlimited':'不限','Unknown':'未知',
  });

  const units = { second:'秒', minute:'分钟', hour:'小时', day:'天', week:'周', month:'个月', year:'年' };
  const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
  function localDate(text) {
    const when = /^(in )?(\d+) (second|minute|hour|day|week|month|year)s?( ago)?$/.exec(text);
    if (when && (when[1] || when[4])) return when[2] + ' ' + units[when[3]] + (when[1] ? '后' : '前');
    const date = /^(?:(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) )?([A-Z][a-z]{2}) (\d\d?),? (\d{4})$/.exec(text);
    if (date && months.includes(date[1])) return date[3] + '年' + (months.indexOf(date[1])+1) + '月' + Number(date[2]) + '日';
    return null;
  }
  function translate(value) {
    if (!value || value.length > 500) return value;
    const original = value.trim();
    const text = original.replace(/\s+/g, ' ');
    if (!text || !/[A-Za-z]/.test(text)) return value;
    let zh = labels.get(text) ?? localDate(text);
    if (!zh && /^Welcome back, Administrator\b/.test(text)) zh = '欢迎回来，管理员';
    if (!zh && /^(Expand|Collapse) /.test(text)) {
      const name = labels.get(text.slice(text.indexOf(' ')+1));
      if (name) zh = (text.startsWith('Expand') ? '展开' : '收起') + name;
    }
    if (!zh && /^Total: \d+$/.test(text)) zh = '共 ' + text.slice(7) + ' 人';
    const capacity = /^([\d.%]+) of ([\d.%/h]+) max$/.exec(text);
    if (capacity) zh = capacity[1] + '，上限 ' + capacity[2].replace('/h', '/小时');
    if (!zh && text.includes(' | Hexclave')) {
      const section = labels.get(text.split(' | ')[0]);
      if (section) zh = section + ' | Hexclave';
    }
    return zh ? value.replace(original, () => zh) : value;
  }

  // Change only existing UI text nodes and presentation attributes. Do not
  // rewrite markup or the value of a field, identifier, user row or editor.
  const ignore = 'script,style,pre,code,kbd,textarea,select,option,svg,canvas,[contenteditable]:not([contenteditable="false"]),[translate=no],.monaco-editor,.cm-editor,.pc-hours';
  const attrs = ['title','aria-label','placeholder','alt'];
  // React may attach the header much later than the browser's load event.
  // Avoid changing the text of unhydrated server nodes. Recheck only matches.
  const pending = new Set(), retries = new WeakMap();
  let timer;
  function ready(element, node) {
    if (Object.keys(element).some(k => k.startsWith('__reactProps$'))) return true;
    const attempts = retries.get(node) ?? 0;
    if (attempts >= 100) return false;
    retries.set(node, attempts + 1);
    pending.add(node);
    if (!timer) timer = setTimeout(flush, 150);
    return false;
  }
  function flush() {
    timer = null;
    const batch = [...pending];
    pending.clear();
    for (const node of batch) if (node.isConnected) visit(node);
  }
  function localizeText(node) {
    const parent = node.parentElement;
    if (!parent || !node.data.trim() || node.data.length > 500 || parent.closest(ignore)) return;
    if (parent.closest('[role=gridcell],tbody')) {
      const column = parent.closest('[data-col-id]')?.dataset.colId;
      if (!['lastActiveAt','auth','emailStatus','signedUpAt'].includes(column)) return;
    }
    const translated = translate(node.data);
    if (translated !== node.data && ready(parent, node)) node.data = translated;
  }
  function localizeAttr(element, name) {
    const before = element.getAttribute(name);
    const after = translate(before);
    if (before !== after && ready(element, element)) element.setAttribute(name, after);
  }
  function visit(root) {
    if (root.nodeType === Node.TEXT_NODE) return localizeText(root);
    if (root.nodeType !== Node.ELEMENT_NODE || root.closest(ignore)) return;
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode(n) { return n.nodeType === Node.ELEMENT_NODE && n.matches(ignore) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT; },
    });
    do {
      const n = walk.currentNode;
      if (n.nodeType === Node.TEXT_NODE) localizeText(n);
      else if (n.hasAttributes()) for (const name of attrs) if (n.hasAttribute(name)) localizeAttr(n, name);
    } while (walk.nextNode());
  }
  function start() {
    document.documentElement.lang = 'zh-CN';
    visit(document.body);
    const observer = new MutationObserver(changes => {
      for (const change of changes) {
        if (!change.target.isConnected) continue;
        if (change.type === 'characterData') localizeText(change.target);
        else if (change.type === 'attributes') localizeAttr(change.target, change.attributeName);
        else for (const node of change.addedNodes) if (node.isConnected) visit(node);
      }
    });
    observer.observe(document.body, { subtree:true, childList:true, characterData:true, attributes:true, attributeFilter:attrs });
  }
  if (document.readyState === 'complete') requestAnimationFrame(start);
  else window.addEventListener('load', () => requestAnimationFrame(start), { once:true });
})();
