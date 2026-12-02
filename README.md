# Bun Mail

本地优先的多账号邮件客户端（macOS），Bun + Tauri。**v0.1 只做收信**：IMAP 收信、SQLite 全量缓存、线程聚合、中文全文搜索；发信只保留入口和本地草稿。

![收件箱](docs/screenshot-inbox.png)

![阅读器](docs/screenshot-reader.png)

参考了 Fog 的数据模型与同步思路（Keychain 凭据、`mailbox_state` 增量游标、`remote_location` UID 映射、线程/正文分离、离线缓存），但代码是独立实现。

## 当前能力

- 多账号：Gmail（应用专用密码）、QQ 邮箱（授权码）、163 邮箱（授权码）
- IMAP over TLS；INBOX 启动时同步，随后用 **IMAP IDLE** 实时收信；不支持 IDLE 的服务器自动回退轮询；其他文件夹首次打开时按需同步
- 增量同步：`UIDVALIDITY` / `UIDNEXT` 游标，UID 失效自动重建
- 本地 SQLite：邮件头、正文、附件、线程、文件夹状态
- FTS5（trigram）搜索：主题、发件人、收件人、正文，中文可直接搜
- 三栏界面：账号/文件夹、线程列表、阅读器
- Fog 风格外观：SF 系统字体、发件人品牌头像（域名 favicon，取不到才回退首字母渐变）、原生 Liquid Glass 窗口材质（macOS 26+，旧系统回退 `underWindowBackground`）、圆角浮层与玻璃按钮
- 顶部品牌区、列表工具栏和阅读器标题区都可以拖动窗口
- 账号右键菜单：折叠/展开、刷新、复制账号、移除账号；悬停时只显示折叠按钮，折叠状态会记住
- 只有邮件正文文字可选择；正文右键仅「复制」，选中网址时增加「用默认浏览器打开」
- 邮件正文中的链接点击后直接交给系统默认浏览器打开
- 侧栏和收件列表不可选择文字，并屏蔽浏览器默认右键菜单
- 显示图片按单封邮件记忆；HTTP/HTTPS 图片经本地代理加载，不再被 WKWebView ATS 拦截
- 已读/未读、星标、删除（移到垃圾箱）、附件下载
- 写邮件窗口 + 本地草稿自动保存；发送按钮禁用（未接入 SMTP）
- SSE 实时刷新、账号状态指示、文件夹未读数

## 技术栈

| 层 | 选型 |
|---|---|
| 运行时 | Bun 1.4+ |
| IMAP | `imapflow` |
| MIME | `postal-mime` |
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

- `bun test`：26 个测试通过（线程、搜索、MIME、预览提取、图片偏好、文件夹显示名、文件夹角色、provider、IDLE 参数）
- GreenMail IMAP IDLE 集成测试：另一个 IMAP 会话 `APPEND` 后 **810 ms** 入库（轮询兜底是 10 分钟）
- GreenMail 预览/后台同步测试：纯文本、multipart/alternative、Sent 后台同步均通过
- `bunx tsc`（服务端 + 前端）：通过
- `bun run build`：前端 + 约 86 MB 的 Bun sidecar
- `bunx tauri build --debug`：`.app` 与 `.dmg` 打包成功，sidecar 位于 `Contents/MacOS/bun-mail-server`
- 浏览器 UI：收件箱、阅读器、写邮件草稿保存、添加账号弹窗

**未验证**：真实 Gmail / QQ / 163 账号登录（需要你的授权码）、release 签名与公证。

## 已知限制（v0.1）

- **发信未实现**：composer 只保存本地草稿，没有 SMTP/Graph/Gmail 发送。
- **只支持 Gmail / QQ / 163**，无 OAuth2、无自定义 IMAP。
- IDLE 依赖服务器支持；不支持 IDLE 的服务器会回退到轮询（约 60 秒）。
- 非 INBOX 文件夹首次打开才同步，不做后台全量同步。
- 已读/星标只对“新拉取的邮件”回写服务器状态；历史邮件的服务器端变更不会自动对账。
- 无桌面通知、无归档/稍后处理、无标签体系、无规则/过滤器。
- 列表预览是启发式解析 `BODY[1]`；极端 MIME 结构可能没有预览，需要时可以改用 BODYSTRUCTURE 精确定位文本 part。
- 远程图片代理只允许 http/https、单张 4 MB 以内，并拒绝内网/回环地址；`cid:` 内嵌图片暂未映射到本地附件。
- 「显示图片」按单封邮件记忆；不会自动对同一发件人的其他邮件放行。
- 头像优先请求发件人域名的 favicon（子域失败时回退父域），失败才用首字母渐变；不抓取个人照片/BIMI，也不使用第三方头像服务。头像由本地代理请求，会访问发件人域名。
- 后台只同步各文件夹最近 300 封，更早的邮件在打开文件夹时按需同步。
- 无签名/公证配置、无 CSP（`tauri.conf.json` 中 `csp: null`），发布前需要补。
- 数据库和附件未加密（依赖 FileVault）；不要在没有磁盘加密的机器上存敏感邮件。

## 路线图

1. IMAP IDLE + 断线重连补齐（替换轮询）
2. 历史邮件标志位对账、文件夹全量后台同步
3. OAuth2（Gmail / Outlook）与自定义 IMAP
4. 桌面通知、归档、稍后处理、标签
5. SMTP 发信 + 服务端草稿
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
| Tauri 构建报 rustc 版本低 | 项目已锁 `1.95.0`；执行 `rustup toolchain install 1.95.0` |
| 钥匙串弹窗 | 首次读写凭据时允许 `security` 访问 |
| 界面空白 | 确认 API 在 `http://127.0.0.1:43117/api/health` 可访问 |

## 说明

本项目仅用于收自己的邮件，不包含任何绕过授权或破解第三方软件的功能。Fog 仅作为产品与数据模型参考。