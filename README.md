# Bun Mail

本地优先的多账号邮件客户端（macOS），Bun + Tauri。IMAP 收信、SQLite 全量缓存、线程聚合、中文全文搜索，并内置参考 Fog 撰写的富文本写信窗口：SMTP 发信、抄送/密送、附件、内联图片、本地草稿自动保存。

![收件箱](docs/screenshot-inbox.png)

![阅读器](docs/screenshot-reader.png)

![写邮件](docs/screenshot-compose.png)

参考了 Fog 的数据模型与同步思路（Keychain 凭据、`mailbox_state` 增量游标、`remote_location` UID 映射、线程/正文分离、离线缓存），但代码是独立实现。

## 当前能力

- 多账号：Gmail（应用专用密码）、QQ 邮箱（授权码）、163 邮箱（授权码）
- 添加账号：侧栏底部「添加邮箱账号」按钮打开 Fog 风格左右分栏，Gmail / QQ 官方图标 / 163 品牌图标、右侧授权码步骤与官方跳转链接；可上传头像，写邮件时显示为发件人头像
- IMAP over TLS；INBOX 启动时同步，随后用 **IMAP IDLE** 实时收信；不支持 IDLE 的服务器自动回退轮询；其他文件夹首次打开时按需同步
- 增量同步：`UIDVALIDITY` / `UIDNEXT` 游标，UID 失效自动重建
- 本地 SQLite：邮件头、正文、附件、线程、文件夹状态
- FTS5（trigram）搜索：主题、发件人、收件人、正文，中文可直接搜
- 三栏界面：账号/文件夹、线程列表、阅读器；列表工具栏可在「全部 / 未读」之间切换筛选，选择会记住
- 点击账号直接进入该账号收件箱，列表标题显示账号的显示名称；其他文件夹显示文件夹名
- 账号连接状态显示在头像上：连接/同步时头像外圈转圈且账号名变灰，出错时头像角标变色、账号名变红，正常状态不显示绿点
- 头像选择调用系统文件选择框，跟随系统语言显示，只允许 PNG / JPEG / GIF / WebP / BMP / TIFF 等常见图片格式
- Fog 风格外观：SF 系统字体、发件人品牌头像（域名 favicon，取不到才回退首字母渐变）、原生 Liquid Glass 窗口材质（macOS 26+，旧系统回退 `underWindowBackground`）、圆角浮层与玻璃按钮
- 顶部品牌区、列表工具栏和阅读器标题区都可以拖动窗口
- 账号右键菜单：折叠/展开、刷新、复制账号、修改名称、修改头像、移除账号；悬停时在折叠按钮左侧显示刷新按钮，折叠状态会记住
- 只有邮件正文文字可选择；正文右键仅「复制」，选中网址时增加「用默认浏览器打开」
- 邮件正文中的链接点击后直接交给系统默认浏览器打开
- 侧栏和收件列表不可选择文字，并屏蔽浏览器默认右键菜单
- 显示图片按单封邮件记忆；HTTP/HTTPS 图片经本地代理加载，不再被 WKWebView ATS 拦截
- 已读/未读、星标、删除（移到垃圾箱）、附件下载
- Fog 风格写邮件窗口：发件账号切换、收件人/抄送/密送标签、主题、富文本工具栏（粗体/斜体/下划线/删除线、颜色、列表、引用、链接、清除格式）、内联图片、附件、⌘↩ 发送、Esc 关闭
- 阅读器「回复」会带入原收件人、`Re:` 主题、引用正文和 `In-Reply-To` / `References`，回复在收件人端仍归入同一线程
- SMTP over TLS 发信（Gmail / QQ / 163），发件成功后把副本 APPEND 到服务器「已发送」并同步到本地
- 本地草稿自动保存（含正文 HTML、抄送/密送、附件和回复头）；关闭窗口或按 Esc 时保存
- SSE 实时刷新、账号状态指示、文件夹未读数

## 技术栈

| 层 | 选型 |
|---|---|
| 运行时 | Bun 1.4+ |
| IMAP | `imapflow` |
| SMTP | 内置 TLS 客户端 + 自建 MIME（无额外依赖） |
| MIME | `postal-mime`（解析）、`src/smtp/mime.ts`（生成） |
| 数据库 | `bun:sqlite`（WAL + FTS5） |
| UI | React 19 + Vite 8 |
| 桌面壳 | Tauri 2（Bun sidecar） |
| HTML 清洗 | DOMPurify |
| 凭据 | macOS Keychain（`security` CLI） |

## 目录

```
src/                 Bun 后端
  main.ts            HTTP API + SSE + 启动
  config.ts          端口、数据目录、轮询参数
  db/                schema、仓储、FTS 维护
  imap/              provider 预设、同步、账号运行时
  smtp/              发信 MIME 构建、SMTP TLS 客户端
  mime/              MIME 解析
  auth/              Keychain 读写
web/                 React 前端
  src/components/    Sidebar / ThreadList / Reader / Composer / AddAccount
src-tauri/           Tauri 外壳（Rust）
scripts/             开发与 sidecar 构建脚本
tests/               bun:test
```

## 开发

要求：macOS 13+、Bun 1.4+、Rust 1.95（见 `src-tauri/rust-toolchain.toml`）、Xcode Command Line Tools。

```bash
bun install

# 方式 A：只跑 API + Vite（浏览器打开 http://localhost:5173）
bun run dev

# 方式 B：跑完整 Tauri 应用（Tauri 会自己拉起 Bun 服务）
bun run tauri dev
```

> 两种方式都会占用 `127.0.0.1:43117`，不要同时启动。

构建：

```bash
bun run build          # 构建前端 + 编译 Bun sidecar
bun run tauri build    # 打包 .app / dmg
```

测试：

```bash
bun test
```

## 账号准备

### Gmail

1. Google 账号 → 安全性 → 开启两步验证；
2. 在同一页面生成「应用专用密码」；
3. 在 Bun Mail 里选 Gmail，填邮箱 + 16 位应用专用密码。

普通 Google 密码不能用于 IMAP；若组织管理员禁用了应用专用密码，需要改用 OAuth（当前版本未实现）。

### QQ 邮箱

1. QQ 邮箱 → 设置 → 账号 → POP3/IMAP 服务；
2. 开启 IMAP，生成「授权码」；
3. 在 Bun Mail 里选 QQ 邮箱，填邮箱 + 授权码。

### 163 邮箱

1. 163 邮箱 → 设置 → POP3/SMTP/IMAP；
2. 开启 IMAP 服务，生成「授权码」；
3. 在 Bun Mail 里选 163，填邮箱 + 授权码。

客户端会自动发送 IMAP `ID` 命令，避免 163 的 “Unsafe Login” 拒绝。

发信使用同一份账号密码/授权码：Gmail 走 `smtp.gmail.com:465`，QQ 走 `smtp.qq.com:465`，163 走 `smtp.163.com:465`。如果收信能登录但发信提示认证失败，通常是该服务商的 SMTP 开关没有打开，或者授权码已重置。

## 写邮件

点击顶部工具栏的「+」或按 `c` 打开写信窗口。界面参考 Fog：

- 左上角依次是关闭、添加附件、插入图片、格式工具栏、更多；右上角蓝色按钮发送
- 「发件人」可以切换账号；「收件人」支持回车/逗号/分号生成地址标签，也可以直接粘贴多个地址
- 「抄送」「密送」按需展开
- 格式工具栏与 Fog 一致：粗体、斜体、下划线、删除线、文字颜色、无序/有序列表、引用、链接、清除格式
- 可直接把图片拖进正文或粘贴剪贴板图片；图片在发送时会转成 `multipart/related` 的 CID 内联图，不依赖图床
- 附件限制：单个 20 MB、合计 25 MB；超过会在发送前提示
- 草稿在输入后自动保存到本地 SQLite；关闭窗口时会再保存一次
- 如果本地有未发送的草稿，新写信窗口顶部会出现「上次草稿」提示，可以一键恢复（目前只提示最近一份）
- `⌘↩` 发送，`Esc` 关闭并保存草稿

发送流程：

1. 用 Keychain 中的账号凭据连接服务商 SMTP（TLS，证书校验开启）；
2. 生成 UTF-8 的 `multipart/alternative`（纯文本 + HTML）；有内联图片时套 `multipart/related`，有附件时再套 `multipart/mixed`；
3. 收件人放进 SMTP envelope，`密送` 不写入邮件头；
4. 发送成功后把原始 MIME APPEND 到服务器的「已发送」，并同步到本地；APPEND 失败不会把已发出的邮件误报为发送失败，只在结果里返回提示。

> 当前草稿只保存在本地，不会同步到服务器 Drafts；恢复入口只提供最近一份草稿，完整草稿列表尚未实现。

## 演示数据（无需真实邮箱）

```bash
# 终端 1：启动 API（会创建数据目录）
BUN_MAIL_DATA_DIR=/tmp/bunmail-demo bun run src/main.ts

# 终端 2：写入一个禁用的演示账号和 4 封邮件
BUN_MAIL_DATA_DIR=/tmp/bunmail-demo bun run scripts/seed-demo.ts
```

然后打开 <http://127.0.0.1:43117>。

## 数据与凭据

- 数据库：`~/Library/Application Support/BunMail/mail.db`
- 附件：`~/Library/Application Support/BunMail/attachments/<accountId>/<messageId>/`
- 凭据：macOS 钥匙串，service = `com.bunmail.desktop`，account = 邮箱地址

重置某个账号：

```bash
# 先退出 Bun Mail
rm -rf "$HOME/Library/Application Support/BunMail"
security delete-generic-password -s com.bunmail.desktop -a you@gmail.com
```

## 同步机制

1. 账号启动：TLS 连接 → `LIST` 文件夹 → `SELECT INBOX` → 记录 `uidValidity/uidNext`；
2. 首次同步：`UID FETCH 1:*` 拉邮件头（上限 `BUN_MAIL_HEADER_LIMIT`，默认 2000），正文按需 `BODY.PEEK[]`；
3. 增量：从 `uidNext` 开始拉新邮件头；`UIDVALIDITY` 变化时清空该文件夹并重建；
4. **IDLE**：连接空闲后自动进入 IDLE；服务器推送 `EXISTS` / `EXPUNGE` / `FLAGS` 时立即做增量同步或本地标志位更新；每 25 分钟重启一次 IDLE，10 分钟做一次兜底轮询；
5. **后台同步**：INBOX 完成后顺序同步 Sent/Drafts/Trash/Archive，每个文件夹取最近 300 封；
6. 其他文件夹：首次打开时触发一次按需同步，随后重新选中 INBOX，保证 IDLE 继续监听新邮件；
7. **列表预览**：前端对当前页没有摘要的会话调用 `/api/previews`，服务端只拉 `BODY[1]<0.1600>`（必要时尝试 `1.1` / `TEXT`），提取纯文本后写库；
8. 正文：打开邮件时拉取完整 MIME，解析 HTML/文本/附件，写入 `message_body` 与 `attachment`；
9. 线程：`References` / `In-Reply-To` + `message_ref` 映射聚合；
10. 搜索：正文或预览写入后更新 FTS5 索引。

端口/参数可用环境变量覆盖：

```bash
BUN_MAIL_PORT=43117
BUN_MAIL_DATA_DIR="$HOME/Library/Application Support/BunMail"
BUN_MAIL_IDLE=1                 # 0 = 关闭 IDLE，只用轮询
BUN_MAIL_IDLE_DELAY_MS=1000     # 连接空闲多久后进入 IDLE
BUN_MAIL_MAX_IDLE_MS=1500000    # 每 25 分钟重启一次 IDLE
BUN_MAIL_POLL_MS=600000         # IDLE 开启时的兜底轮询；无 IDLE 时固定 60 秒
BUN_MAIL_HEADER_LIMIT=2000
BUN_MAIL_BACKGROUND_SYNC=1       # 0 = 不同步 Sent/Drafts/Trash
BUN_MAIL_SECONDARY_LIMIT=300     # 每个后台文件夹同步最近多少封
```

## 已验证

- `bun test`：40 个测试通过（线程、搜索、MIME 解析/生成、SMTP 会话与认证错误、邮箱 UIDNEXT 缺失、预览提取、图片偏好、文件夹显示名、文件夹角色、provider、IDLE 参数）
- GreenMail IMAP IDLE 集成测试：另一个 IMAP 会话 `APPEND` 后 **810 ms** 入库（轮询兜底是 10 分钟）
- GreenMail 预览/后台同步测试：纯文本、multipart/alternative、Sent 后台同步均通过
- `bunx tsc`（服务端 + 前端）：通过
- `bun run build`：前端 + 约 86 MB 的 Bun sidecar
- `bunx tauri build --debug`：`.app` 与 `.dmg` 打包成功，sidecar 位于 `Contents/MacOS/bun-mail-server`
- 浏览器 UI：收件箱、阅读器、写邮件/富文本编辑/抄送密送/附件/内联图片/草稿保存、添加账号弹窗
- 用本地假 SMTP 服务器验证了发信命令、认证失败提示、收件人拒绝和点号转义

**未验证**：真实 Gmail / QQ / 163 账号登录和真实发信（需要你的授权码）、release 签名与公证。

## 已知限制

- **只支持 Gmail / QQ / 163**，无 OAuth2、无自定义 IMAP/SMTP。
- 草稿只存在本地，不会 APPEND 到服务器 Drafts；只提供最近一份草稿的恢复提示，没有完整草稿列表。
- 富文本编辑基于 contenteditable + `document.execCommand`，不做服务端 HTML 清洗；粘贴的复杂网页样式可能被带进正文。
- 收件人补全、联系人建议、签名、模板、定时发送尚未实现。
- 附件单封上限 20 MB、合计 25 MB；内联图片单张 8 MB，正文图片与附件合计 25 MB。
- 「已发送」副本依赖 IMAP APPEND；服务器没有 Sent 文件夹或连接不可用时，邮件已经发出但本地不会出现副本。
- 如果服务商已经自动把 SMTP 发件保存到「已发送」，再 APPEND 可能产生一份重复副本。
- IDLE 依赖服务器支持；不支持 IDLE 的服务器会回退到轮询（约 60 秒）。
- 非 INBOX 文件夹首次打开才同步，不做后台全量同步。
- 已读/星标只对“新拉取的邮件”回写服务器状态；历史邮件的服务器端变更不会自动对账。
- 无桌面通知、无归档/稍后处理、无标签体系、无规则/过滤器。
- 列表预览是启发式解析 `BODY[1]`；极端 MIME 结构可能没有预览，需要时可以改用 BODYSTRUCTURE 精确定位文本 part。
- 远程图片代理只允许 http/https、单张 4 MB 以内，并拒绝内网/回环地址；`cid:` 内嵌图片暂未映射到本地附件。
- 「显示图片」按单封邮件记忆；不会自动对同一发件人的其他邮件放行。
- 账号头像保存为 192×192 的 JPEG data URL，随该账号显示在侧栏和写邮件窗口；文件选择框由 Tauri 侧调用 macOS `NSOpenPanel`，扩展名过滤在面板内生效
- 头像优先请求发件人域名的 favicon（子域失败时回退父域），失败才用首字母渐变；不抓取个人照片/BIMI，也不使用第三方头像服务。头像由本地代理请求，会访问发件人域名。
- 后台只同步各文件夹最近 300 封，更早的邮件在打开文件夹时按需同步。
- 无签名/公证配置、无 CSP（`tauri.conf.json` 中 `csp: null`），发布前需要补。
- 数据库和附件未加密（依赖 FileVault）；不要在没有磁盘加密的机器上存敏感邮件。

## 路线图

1. IMAP IDLE + 断线重连补齐（替换轮询）
2. 历史邮件标志位对账、文件夹全量后台同步
3. OAuth2（Gmail / Outlook）与自定义 IMAP
4. 桌面通知、归档、稍后处理、标签
5. 服务端草稿同步、联系人补全、签名与模板
6. 签名、公证、CSP、自动更新

## IDLE 冒烟测试（可选）

需要 Java 和 GreenMail：

```bash
java -Dgreenmail.setup.test.all -Dgreenmail.users=test:test@localhost \
  -Dgreenmail.hostname=127.0.0.1 -jar greenmail-standalone.jar
BUN_MAIL_IDLE=1 bun run scripts/idle-smoke.ts
bun run scripts/preview-smoke.ts
```

## 故障排查

| 现象 | 处理 |
|---|---|
| `EADDRINUSE 43117` | 先退出另一个 `bun run dev` / Tauri 实例 |
| Gmail 认证失败 | 确认用的是应用专用密码（16 位），不是 Google 密码 |
| 163 提示 Unsafe Login | 确认网页端已开启 IMAP；客户端会自动发 `ID`，仍失败请重新生成授权码 |
| 发信提示认证失败 | 确认该邮箱已开启 SMTP；Gmail 用应用专用密码、QQ/163 用授权码；收信与发信通常共用同一份凭据 |
| 发信提示找不到发件服务器 | 检查网络/代理是否拦截 465 端口；客户端使用隐式 TLS |
| open 调试 App 后一直“无法连接本地服务” | debug 外壳会依次尝试 `~/.bun/bin/bun`、`/opt/homebrew/bin/bun`、`/usr/local/bin/bun`；仍找不到时可 `BUN_MAIL_BUN=/path/to/bun open ...` |
| Tauri 构建报 rustc 版本低 | 项目已锁 `1.95.0`；执行 `rustup toolchain install 1.95.0` |
| 钥匙串弹窗 | 首次读写凭据时允许 `security` 访问 |
| 界面空白 | 确认 API 在 `http://127.0.0.1:43117/api/health` 可访问 |

## 说明

本项目仅用于收自己的邮件，不包含任何绕过授权或破解第三方软件的功能。Fog 仅作为产品与数据模型参考。