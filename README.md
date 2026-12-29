# Bun Mail

**macOS 上本地优先的多账号邮件客户端** · Bun + Tauri

[![License: GPL-3.0-or-later](https://img.shields.io/badge/license-GPL--3.0--or--later-blue.svg)](LICENSE)
[![macOS 13+](https://img.shields.io/badge/platform-macOS%2013%2B-lightgrey.svg)](#快速开始)
[![Bun 1.4+](https://img.shields.io/badge/Bun-1.4%2B-000000.svg)](https://bun.sh)
[![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB.svg)](https://tauri.app)

Bun Mail 把 Gmail、Outlook、iCloud 邮箱、QQ 邮箱、163 邮箱和其他 IMAP 邮箱同步到本机：邮件头、正文、附件和线程都落在 SQLite，
FTS5 建中文全文索引，断网也能翻已缓存的邮件。三栏界面管收件箱，富文本写信窗口管发信、
抄送密送、附件、内联图片和草稿，账号凭据只进 macOS 钥匙串。

![三栏主界面：统一收件箱、按日期分组的线程列表和阅读器](docs/screenshot-inbox.png)

![写信窗口：发件账号、富文本工具栏、附件与存草稿](docs/screenshot-compose.png)

![添加邮箱账号：Gmail、Outlook、iCloud、QQ、163 与其他 IMAP 六个入口](docs/screenshot-add-account.png)

## 功能

### 账号与同步

- **多账号**：Gmail、Outlook、iCloud 邮箱、QQ 邮箱、163 邮箱和其他 IMAP 邮箱各自独立连接，互不影响
- **添加账号**：顶部一行六宫格选择服务商（Gmail / Outlook / iCloud / QQ / 163 / 其他邮箱），选中后下方显示对应的授权步骤和官方设置页链接；Outlook 走 Microsoft OAuth 设备码登录，iCloud 用 App 专用密码，其他邮箱手动填写 IMAP / SMTP；显示名称与发件人名称并排填写，头像走系统文件面板（PNG / JPEG / GIF / WebP 等），写信时作为发件人头像
- **IMAP over TLS**：启动时同步 INBOX；支持 IDLE 的服务器实时收信，不支持时自动回退轮询
- **增量同步**：`UIDVALIDITY` / `UIDNEXT` 游标，UID 失效自动重建；首次同步最多回填 2000 封
- **后台同步**：INBOX 之后顺序拉取 Sent / Drafts / Trash / Archive（各最近 300 封），其他文件夹首次打开时按需同步
- **统一收件箱**：所有账号的收件箱合并查看，未读数汇总；点账号名直接进入该账号收件箱
- **文件夹**：按收件箱 / 已发送 / 草稿 / 归档 / 垃圾邮件等角色排序，显示未读数；中文界面下英文特殊文件夹名（例如 QQ 的 Sent Messages / Junk / Deleted Messages）按角色显示为中文，英文界面下显示服务器上的原名。服务器上的两级目录按层级显示，下层文件夹缩进在上层文件夹下面
- **账号状态**：连接/同步时头像外圈转圈、账号名变灰；连接失败或授权过期时角标变色，可重新填写授权码
- **账号菜单**：单击账号名选中并展开文件夹，双击已展开的账号折叠；右键菜单提供刷新、复制地址、修改名称；「修改名称」可分别设置显示名称和发件人名称，折叠状态会记住。更换头像和移除账号在设置窗口的「账号管理」里
- **账号备份**：菜单「Bun Mail」→「加密导出账号」生成 `.bmail` 文件；密码用 scrypt 派生密钥、AES-256-GCM 加密，账号密码 / Microsoft 登录令牌 / 显示名称 / 头像 / 自定义服务器，以及已配置的 AI 翻译供应商和它们的 API Key 都只在密文里。「导入账号」逐个验证连接后添加，已存在的邮箱自动跳过，密码错误、授权失效或网络问题会列在导入结果里；备份里的 AI 翻译供应商配置和 Key 会一并恢复，同名供应商以备份为准，本机独有的供应商保留

  ![菜单：检查更新下方两条分割线之间是「加密导出账号」和「导入账号」，重新启动单独放在下面](docs/app-menu-transfer.png)
- **账号管理**：设置窗口里的「账号管理」页按账号管理——改名称（显示名称与发件人名称）、换头像、移除账号（移除前二次确认，并说明本地邮件、附件和签名选择会一起删除）；每个账号的文件夹分开管理
- **文件夹管理**：设置窗口「账号管理 › 文件夹」里管理的是邮箱服务器上的真实文件夹——新建文件夹会真的在服务器上建出来（IMAP CREATE），把文件夹移到另一个文件夹下会改它的路径（IMAP RENAME），删除文件夹也会连同里面的邮件一起从服务器上删掉。收件箱、已发送、草稿箱固定在最上方不能移动，其余文件夹都能归到另一个文件夹下，形成两级结构；一个文件夹最多两级。文件夹改名或移动时，本地索引里的邮件跟着走，指向它的归档规则也跟着走；文件夹被删掉后，指向它的规则会标出「目标文件夹已不存在」而不是静默失效。侧边栏按这个层级显示，「移动到…」菜单里下层文件夹列在上层文件夹下面
- **归档规则**：按发件人、发件人域名、主题关键字、正文关键字、收件人、抄送人、有无附件、邮件超过几天等条件自动归档，新邮件到达时符合全部条件的邮件会移到服务器上的目标文件夹（可以是自己新建的文件夹）；每条规则可勾选「在收件箱中保留」（复制一份过去），不勾选则把邮件移出收件箱。规则只处理收件箱里的邮件，条件之间是「且」的关系；正文条件的邮件需要先取回正文才会命中。规则存在本地数据库里，账号删除时一并删除
- **163 红旗邮件**：在「收件箱」下额外提供 `\Flagged` 筛选；红旗邮件的发件人和预览在列表中显示红色，
  阅读器仅标题显示红色。Gmail / QQ 继续使用星标
- **标志位与邮件集合对账**：每次同步后把本地索引和服务器对齐——在手机上读过、标过星、回复过的邮件会跟着变（未读数和程序坞角标不再长期偏大），在别处删掉的邮件会从列表里消失，同步时漏掉的邮件会被补进来。支持 CONDSTORE 的服务器（Gmail、Outlook）只取变化的部分；不支持的（163、QQ）分批取本地已存邮件的标志位。标志位每 5 分钟比对一次（`BUN_MAIL_FLAG_RECONCILE_MS`），邮件集合每次同步都比对。回复过的邮件会显示「已回复」

### 列表与阅读

- **三栏布局**：账号/文件夹、线程列表、阅读器；SF 系统字体、原生 Liquid Glass 窗口材质（macOS 26+，旧系统回退 `underWindowBackground`）、圆角浮层；品牌区、列表工具栏和阅读器标题区都可以拖动窗口
- **可调分栏**：列表与阅读器之间的分割线可以拖动，列表宽度限制在默认宽度的 70%–150%，双击分割线恢复默认宽度；拖动结果会记住，缩小窗口超过断点时自动回收到当前布局的范围内。阅读区的宽度不会低于邮件列表能拉到的最大宽度，窗口不够宽时列表的最大宽度自动收窄，阅读区不会被拖成一条缝
- **按日期分组**：今天 / 昨天 / 本周（周一为界）/ 月份（跨年份带年份前缀），分组标题随列表滚动，不做吸顶
- **筛选与分页**：列表工具栏右侧一个图标加文字的筛选按钮，默认「全部」，点一下「未读」，再点一下回到「全部」，选择会记住；每页 50 个线程，列表底部「加载更多」
- **搜索**：FTS5 trigram 索引主题、发件人、收件人、摘要和正文，中文不需要分词，不足 3 个字符时回退 LIKE；按 `/` 直接聚焦搜索框
- **线程聚合**：按 `References` / `In-Reply-To` 合并会话，列表显示参与者、封数、附件和未读标记（附件标记来自同步头信息时一并取回的 MIME 结构，不用打开邮件）
- **阅读器**：清洗后的 HTML 正文、远程图片默认拦截并按单封邮件放行、`cid:` 内联图片直接映射到本机附件（点开时才下载对应的那一部分）、附件下载、草稿箱专用工具栏；正文还在从服务器取时先显示列表里的摘要
- **正文预取**：连接完成后预取该账号收件箱最新 30 封的正文，新邮件到达时立即预取，列表翻页时预取当前页前 30 个会话。预取只取 `text/plain` 和 `text/html` 两部分，附件不下载；打开邮件、标已读等操作优先于预取。打开没预取过的邮件仍然按需拉取整封；预取过的邮件，附件在点开时才下载对应的那一部分。数量由 `BUN_MAIL_PREFETCH` 控制，`0` 关闭
- **邮件操作**：回复 / 全部回复 / 转发、已读/未读、星标 / 红旗、归档、移动到指定文件夹、标记为垃圾 / 这不是垃圾、恢复到收件箱、删除到垃圾箱；阅读器工具栏和每封邮件的卡片上都能操作
- **多选与批量操作**：行首复选框（悬停或已有选中时显示）、`⌘/Ctrl`+点击单选、`Shift`+点击选一段；选中后列表顶部出现批量栏（已选 N 项、全选本页、取消选择，以及归档、移动到…、垃圾、已读、未读、星标、删除），一次请求处理整批，逐个会话报告结果。在「已删除」里删除是彻底删除并二次确认；右键菜单对选中行操作时作用于整批；`Esc` 取消选择
- **列表右键菜单**：草稿箱第一项为「写邮件」（与阅读器右上角的写邮件一致），其余是「设为已读 / 标记为未读」和「删除」；其他文件夹提供归档、移动到…、垃圾、已读 / 未读、星标和删除。删除会把整段会话移到「已删除」，草稿直接清除；在「已删除」中改为「彻底删除」并二次确认
- **清空垃圾箱**：打开某个账号的「已删除」时，标题行出现「清空垃圾箱」，二次确认后永久删除该文件夹里的全部邮件
- **全部标为已读**：统一收件箱、单个账号收件箱和垃圾邮件箱的标题行右侧显示「全部标为已读」图标，只在该范围还有未读邮件时出现；点击后把这一个范围的邮件在服务器和本地都标为已读——统一收件箱只动各账号的收件箱，垃圾邮件箱的未读不受影响。草稿箱、已删除和其它文件夹不提供这个操作
- **正文交互**：只有正文文字可选中；正文右键提供「复制」，选中网址时增加「用默认浏览器打开」
- **即时提示**：按钮和图标上的提示（`title`）在鼠标移上去时立即显示，不再等系统提示的延迟；提示跟随控件，控件消失或被禁用时自动收起。鼠标在相邻按钮之间移动时提示不消失，只换文字，停在按钮上也不会闪。头像、日期、被截断的文件名等文字上的提示，以及侧栏的账号和文件夹条目，保持系统行为
- **安全边界**：HTTP(S) 图片经本地代理加载（只允许公网地址、单张不超过 4 MB），正文链接交给系统默认浏览器；正文之外的界面不可选择文字，列表与账号使用应用内右键菜单；WKWebView 原生右键菜单（含「重新加载」）全局屏蔽，仅输入框和正文编辑器保留系统编辑菜单
- **发件人头像**：优先请求域名 favicon（子域失败回退父域），取不到才用首字母渐变，不使用第三方头像服务

### 写信与发信

- **富文本写信窗口**：发件账号切换、收件人地址标签、抄送/密送、格式工具栏
- **回复 / 全部回复 / 转发**：回复优先写到 `Reply-To` 指定的地址（没有才写发件人；邮件头同步时一并保存，更早同步进来的邮件在第一次回复时向服务器补读一次）；全部回复把原邮件的收件人和抄送里除自己以外的人放进抄送；转发带 `Fwd:` 主题、原文头信息（发件人 / 日期 / 主题 / 收件人）和原文正文，并带上原邮件的附件（超过单封 20 MB / 合计 25 MB 的部分跳过并提示）。回复成功后会在服务器上给原邮件打 `\Answered`
- **签名**：设置 →「签名」里维护一份全局签名列表（添加 / 编辑 / 删除），每个账号分别选择「新邮件」和「回复和转发」用哪一个（或「无」）；写信时按所选账号自动插入，回复默认放在引用原文上方，可切换为下方；「更多」菜单里可以临时换签名或取消
- **附件与内联图片**：拖入或粘贴图片，发送时转成 CID 内联图；附件单封 20 MB、合计 25 MB
- **草稿**：手动存到服务器「草稿箱」，重复保存替换同一份；离线先落本地，连上后补传
- **发信**：SMTP over TLS（465），成功后把原始 MIME APPEND 到「已发送」；`⌘↩` 发送

### 翻译

- **按需出现**：用主题 + 摘要判断语言，正文还没下载就能提示；`T` 翻译，再按恢复原文
- **保留结构**：按段落翻译，链接、粗体、颜色、图片都留在原位
- **可选 AI**：最多 3 个供应商（DeepSeek / MiniMax 预设 + 1 个自定义），各存各的配置和密钥，选一个使用；失败自动回退 Google；译文落 SQLite 缓存

### 设置与外观

- **左右布局的设置窗口**：侧边栏底部的齿轮打开「设置」，左侧导航（通用设置 / 账号管理 / 翻译设置 / 账户登录），右侧是内容，后续新增设置项直接往左栏加
- **液态玻璃**：设置窗口的面板、分组卡片和控件（开关、分段控件、下拉、输入框、按钮、删除确认）改用 [glisse](https://github.com/0kzh/glisse) 的 Liquid Glass 组件；面板是半透明磨砂玻璃加亮边，按住开关或分段控件时滑块会抬起成透镜。设置窗面积超过 glisse 的折射阈值，所以不折射背后的页面（WKWebView 本来也不折射）
- **语言**：通用设置「基础」的第一项，三档「跟随系统 / 简体中文 / English」；默认跟随系统（按系统首选语言顺序取第一个支持的语言，繁體系统落到简体中文）。切换后界面、日期与分组、写信内容、系统通知和文件面板立即跟着变；菜单栏是启动时建的，重启后生效（可用菜单里的「重新启动」）。字典与错误码见 [docs/i18n.md](docs/i18n.md)
- **外观分段控件**：通用设置里「外观」一行右侧是分段控件，浅色 / 深色 / 跟随系统三档切换；选中立即生效并会记住，再次打开 App 也保持
- **浅色底色**：浅色模式的窗口背景固定为浅蓝渐变，不再透出背后其它应用的窗口颜色；深色模式继续使用原生 Liquid Glass 材质
- **开机自启**：外观下面一行开关，默认关闭；开启后在 `~/Library/LaunchAgents` 注册一个 LaunchAgent，登录 macOS 时自动打开 Bun Mail，关闭开关会删除并卸载该登录项。状态以登录项文件为准，不额外写数据库；只有安装后的 `.app` 能开启，开发服务器里会显示为不可用
- **通用设置**：分「基础」（语言、外观、开机自启）和「通知」两组。通知组里依次是「消息通知」「声音提示」「声音时段」「未读数量角标」。消息通知默认开启，收到新邮件时显示 macOS 系统通知（应用在前台也会弹）；声音提示默认关闭，打开后默认全天播放提示音。「声音时段」只有开始和结束两个时间，由代码判断怎么读：结束晚于开始是当天（06:00 → 18:00），结束早于开始是跨到次日（20:00 → 次日 03:00），两个时间相同是全天；时间没填或格式不对时给红色提示，已保存的时段保持不变。时段只管声音，消息通知不受它影响。「未读数量角标」默认关闭，打开后在程序坞图标上显示统一收件箱的未读数；macOS 只在应用获准发送通知、并且「标记应用图标」打开时才绘制程序坞角标，所以打开这个开关会申请通知权限。角标不会显示时，开关下面会写明原因和做法：通知未获准时提示去「系统设置 › 通知」允许 Bun Mail 并开启「标记应用图标」；通知已获准但「标记应用图标」关闭时提示去开启它。系统拒绝过通知权限时，「消息通知」下面也会提示去开启。「测试」卡片只在开发模式（`vite` 开发服务器）出现，打包后的应用里没有。首次同步某个文件夹只是回填，不算新邮件，不发通知。
- **整体跟随**：窗口材质、菜单栏与红绿灯、列表、阅读器、写信窗口、弹窗和右键菜单都会切换；深色下邮件正文自动反色，图片会反向还原保持原色
- **交互**：点设置窗口外不会关闭，Esc 或右上角关闭；删除签名、清除 AI 配置的确认弹窗打开时，Esc 只关弹窗；设置窗口打开时仍可拖动窗口顶部移动整个 App
- **按需挂载**：设置窗口只在打开时渲染，关闭即卸载，不留下常驻 DOM、定时器或监听

### 自动更新

菜单「检查更新…」或定时自动检查；标题栏显示进度，下载后校验并替换 App。细节见
[自动更新与发布](#自动更新与发布)。

## 技术栈

| 层 | 选型 |
|---|---|
| 运行时 | Bun 1.4+ |
| 桌面壳 | Tauri 2（Bun sidecar） |
| UI | React 19 + Vite 8；设置页控件用 `glisse`（Liquid Glass） |
| IMAP | `imapflow` |
| SMTP | 自建 TLS 客户端 + 自建 MIME 构建（无额外依赖） |
| MIME 解析 | `postal-mime` |
| 数据库 | `bun:sqlite`（WAL + FTS5 trigram） |
| HTML 清洗 | DOMPurify |
| 翻译 | Google `translate_a/t`（本地 Bun 代理 + SQLite 缓存）；可选 OpenAI / Anthropic |
| 多语言 | `i18next` + `react-i18next`，web 与 sidecar 共用 `shared/i18n` 字典 |
| 通知 | macOS `UNUserNotificationCenter`（`src-tauri/src/notifications.m` 这个 Objective-C 小桥），横幅自带系统提示音 `Ping` |
| 凭据 | macOS Keychain（`security` CLI） |

## 项目结构

```
src/                 Bun 后端（HTTP API + SSE）
  main.ts            路由、SSE、发信、翻译与更新接入
  config.ts          端口、数据目录、同步与更新参数
  db/                schema、仓储、FTS 维护
  imap/              provider 预设、同步、账号运行时
  smtp/              SMTP TLS 客户端、MIME 构建
  mime/              MIME 解析、列表摘要提取
  translate/         Google / AI 翻译、批处理、缓存
  signatures.ts      签名列表与各账号默认签名的读写
  update/            latest.json 解析、下载、校验、安装
  auth/              Keychain 读写
  util/              LRU 等小工具
  errors.ts          AppError：带错误码与 HTTP 状态的失败
  i18n.ts            sidecar 自己的少量文案（通知、纯文本兜底、备份文件名）
shared/              前后端共享类型、翻译与更新常量
  errors.ts          错误码 / Notice 契约
  i18n/              语言解析与各语言字典（locales/<语言>/<区域>.json）
web/                 React 前端
  src/components/    Sidebar / ThreadList / Reader / Composer / AddAccount / Translate / Update
  src/lib/           日期分组、格式化、剪贴板、翻译客户端、头像、原生桥
src-tauri/           Tauri 外壳（Rust）
scripts/             开发、sidecar 构建、生产打包、冒烟测试
tests/               bun:test
docs/                截图与设计文档
```

## 快速开始

要求：macOS 13+、Bun 1.4+、Rust 1.100（见 `src-tauri/rust-toolchain.toml`）、Xcode Command Line Tools。

```bash
bun install

# 方式 A：只跑 API + Vite（浏览器打开 http://localhost:5173）
bun run dev

# 方式 B：跑完整 Tauri 应用（Tauri 会自己拉起 Bun 服务）
bun run tauri dev
```

> 两种方式都会占用 `127.0.0.1:43117`，不要同时启动。

不需要真实邮箱也能看界面：

```bash
# 终端 1：启动 API（会创建数据目录）
BUN_MAIL_DATA_DIR=/tmp/bunmail-demo bun run src/main.ts

# 终端 2：写入一个禁用的演示账号和 5 封邮件
BUN_MAIL_DATA_DIR=/tmp/bunmail-demo bun run scripts/seed-demo.ts
```

然后打开 <http://127.0.0.1:43117>。

## 账号准备

添加账号时顶部有六个入口：Gmail、Outlook、iCloud 邮箱、QQ 邮箱、163 邮箱和其他邮箱（IMAP）。
卡片只显示服务商名称，具体的服务器和端口在选中后由内置预设决定。

### Gmail

1. Google 账号 → 安全性 → 开启两步验证；
2. 在同一页面生成「应用专用密码」；
3. 在 Bun Mail 里选 Gmail，填邮箱 + 16 位应用专用密码。

普通 Google 密码不能用于 IMAP；若组织管理员禁用了应用专用密码，需要改用 OAuth（当前版本未实现）。

### Outlook（未验证）

Outlook、Hotmail 和 Microsoft 365 邮箱只接受 Microsoft OAuth 登录，因此需要先配置一个
Azure 应用（client ID 不是密钥，可以安全地保存在本机）：

1. 打开 [Azure 应用注册](https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade)，
   新建一个应用；账户类型选「任何组织目录中的账户和个人 Microsoft 账户」
   （只添加公司账号时也可以选单租户）；
2. 在「身份验证」中添加平台「移动和桌面应用程序」，并把
   **「允许公共客户端流」设为「是」**；设备码登录要求公共客户端，且不需要 client secret。
   如果看到 `AADSTS70002` / `AADSTS7000218`，通常就是这一步没开；
3. 在「API 权限」里添加 **Office 365 Exchange Online** 的委派权限：
   `IMAP.AccessAsUser.All` 和 `SMTP.Send`，并为组织账号授予管理员同意；
4. 把「应用程序(客户端) ID」填到 Bun Mail 的 设置 → 账户登录；
5. 添加账号时选 Outlook，点「使用 Microsoft 登录」，在浏览器里输入弹出的一次性代码并同意权限。

登录令牌保存在 macOS 钥匙串；过期后会在后台自动刷新，刷新失败时账号菜单会提示重新登录。

### iCloud 邮箱

1. 确保 Apple 账号已开启双重认证，并且 iCloud 设置中已启用「iCloud 邮件」；
2. 打开 [Apple 账号 → 登录与安全](https://account.apple.com/account/manage/section/security)，
   生成一个「App 专用密码」（形如 `xxxx-xxxx-xxxx-xxxx`）；
3. 在 Bun Mail 里选 iCloud 邮箱，填邮箱 + App 专用密码。

### QQ 邮箱

1. QQ 邮箱 → 设置 → 账号 → POP3/IMAP 服务；
2. 开启 IMAP，生成「授权码」；
3. 在 Bun Mail 里选 QQ 邮箱，填邮箱 + 授权码。

### 163 邮箱

1. 163 邮箱 → 设置 → POP3/SMTP/IMAP；
2. 开启 IMAP 服务，生成「授权码」；
3. 在 Bun Mail 里选 163，填邮箱 + 授权码。

客户端会自动发送 IMAP `ID` 命令，避免 163 的 “Unsafe Login” 拒绝。

### 其他邮箱（IMAP）

选择「其他邮箱」后填写服务商提供的收信 / 发信服务器、端口和加密方式：

- 收信通常是 `993`（TLS）或 `143`（STARTTLS）；
- 发信通常是 `465`（TLS）或 `587`（STARTTLS）；
- 用户名默认使用邮箱地址，服务商另有要求时可单独填写。

保存前会先用这份配置测试 IMAP 连接，通过后才会写入账号。发信使用同一套服务器设置：
Gmail 走 `smtp.gmail.com:465`，Outlook / iCloud 走 587 端口的 STARTTLS，QQ / 163 走 465 端口的隐式 TLS。
如果收信能登录但发信提示认证失败，通常是服务商的 SMTP 开关没有打开，或者授权码已重置。

## 使用

### 写邮件

点击顶部工具栏的「+」或按 `w` 打开写信窗口：

- 左上角依次是关闭、添加附件、插入图片、格式工具栏、更多；右上角是「存草稿」和蓝色发送按钮
- 「发件人」可以切换账号；「收件人」支持回车/逗号/分号生成地址标签，也可以直接粘贴多个地址
- 账号设置了默认签名时，打开窗口就会把签名放进正文：新邮件放在末尾，回复放在引用原文上方（「签名置于引用文本下方」打开后放在下方）。切换发件人会换成该账号的默认签名，手动改过的签名不会被替换；「更多」菜单里可以临时换签名或选「无」
- 账号可单独设置「发件人名称」：写邮件时收件人看到的是发件人名称，账号列表仍使用显示名称；发件人名称留空时自动跟随显示名称，显示名称为空则不能保存
- 「抄送」「密送」按需展开
- 格式工具栏：粗体、斜体、下划线、删除线、文字颜色、无序/有序列表、引用、链接、清除格式
- 可直接把图片拖进正文或粘贴剪贴板图片；发送时转成 CID 内联图，不依赖图床
- 附件限制：单个 20 MB、合计 25 MB；超过会在发送前提示
- 「存草稿」把草稿 APPEND 到服务器「草稿箱」并同步到本地列表；草稿会带上收件人、抄送/密送、主题、正文、附件和回复头
- 在「草稿箱」里打开草稿时，右上角是「写邮件」和删除；「写邮件」会带入原内容继续编辑，删除前可以反复打开
- 连续点击「存草稿」有 3 秒合并窗口，多次保存更新的是同一份草稿（Message-ID 保持不变，服务器上的旧副本会被替换）
- 关闭按钮、`Esc` 和点击窗口外的遮罩不会自动保存；正文里有未保存的内容（签名和回复引用的原文不算）时会先弹窗确认，选「存草稿」保存后关闭，选「丢弃」直接关闭，选「取消」或再按一次 `Esc` 回到写信。点过「存草稿」且内容没有再改动时直接关闭
- 账号离线时草稿先保存在本地 SQLite，下次启动账号连上后自动补传到「草稿箱」
- `⌘↩` 发送

发送流程：

1. 用 Keychain 中的账号凭据连接服务商 SMTP（TLS，证书校验开启）；
2. 生成 UTF-8 的 `multipart/alternative`（纯文本 + HTML）；有内联图片时套 `multipart/related`，有附件时再套 `multipart/mixed`；
3. 收件人放进 SMTP envelope，`密送` 不写入邮件头；
4. 发送成功后把原始 MIME APPEND 到服务器「已发送」并同步到本地；APPEND 失败不会把已发出的邮件误报为发送失败，只在结果里返回提示。

### 快捷键

| 快捷键 | 作用 |
|---|---|
| `/` | 聚焦搜索框 |
| `w` | 写邮件（仅单键，带修饰键不触发） |
| `j` / `k` | 下一封 / 上一封邮件 |
| `t` | 在阅读器里翻译 / 显示原文 |
| `⌘↩` | 在写信窗口中发送 |
| `Esc` | 关闭写信窗口、弹窗或菜单 |

### 翻译

阅读器右上角的「文A」按钮只在邮件语言与目标语言不同时出现。它先看主题和摘要，
所以正文还没下载就能判断；点击后按段落翻译正文（保留链接、粗体、颜色和图片），
主题也会一起翻译。再点一次或按 `T` 恢复原文。

| 检测到外文 | 翻译之后 |
| --- | --- |
| ![](docs/screenshot-translate-offer.png) | ![](docs/screenshot-translate.png) |

- 目标语言：侧栏底部「翻译设置」中的下拉框，可选简体中文 / 繁體中文 / 英语 / 日语 /
  韩语 / 法语 / 德语 / 西班牙语；默认跟随系统首选语言（优先非英语，回退英语）
- AI 翻译（可选）：在「设置 › 翻译设置 › AI 翻译」里配置，最多 3 个供应商，各有各的协议、
  Base URL、模型 ID 和 API Key，选其中一个使用。点供应商图标切换；点 DeepSeek 或 MiniMax
  预设会自动填好模型 ID 和 Base URL，只需输入 API Key 再点「测试并启用」。测试通过后该
  供应商成为当前使用项并优先用于翻译；未启用、调用失败或返回格式不合法时自动回退 Google。
  支持 OpenAI 兼容 `/v1/chat/completions`、OpenAI Responses `/v1/responses`、Anthropic
  Messages `/v1/messages`。API Key 存在 macOS 钥匙串，不返回给界面、不写入邮件数据库，只随加密的 `.bmail` 备份导出和恢复
- 模型 ID：手填，或点「读取模型」让端点列出模型后从下拉里选（读不到时仍可手填，下拉里选
  「手动输入」切回输入框）；改协议、Base URL 或 Key 后列表作废
- 「测试并启用」：当前使用中的供应商在没有任何改动时不可点；改了任何一项，或该供应商还没
  启用，就可以点
- AI 翻译的速度：翻译请求会关闭模型的思考模式，关不掉的模型（MiniMax）改用最低思考深度
  「低」（端点不支持时自动回退），并把批次并行发送（最多 4 个同时进行）；任一批次失败时
  整个请求回退 Google
- 预设：DeepSeek 用协议「OpenAI 兼容」、Base URL `https://api.deepseek.com`、模型
  `deepseek-flash`；MiniMax（M Plan）用协议「Anthropic Messages」、Base URL
  `https://api.minimax.cn/anthropic`、模型 `MiniMax-M3.1-Flash`、思考模式「低」
- 切换供应商不会清除任何已保存或已输入的内容；「停用 AI」保留该供应商的配置和密钥，
  「清除配置」只删除当前供应商的配置和密钥
- 语言判定：脚本比例 + 简繁标记，零运行时依赖；置信度低时也会提供按钮
- 缓存：段落译文写入 `translation_cache` 表，按 `provider + target + format + sha256(源文)`
  分开缓存；同一段签名/引用只请求一次，重启后仍有效
- 失败：已成功的段落保留译文，失败段落显示原文，并提供「重试」
- 边翻边显示：正文每 40 段一批，译完一批立即显示，其余段落保持原文直到轮到它们

默认使用 Google 的网页翻译端点 `https://translate.googleapis.com/translate_a/t`，不需要
API key。该端点是非官方接口，可能限流或不可用；在大陆网络下通常需要代理。可以把它指向
自建的兼容代理：

```bash
BUN_MAIL_GOOGLE_TRANSLATE_URL=https://your-proxy.example/translate_a/t
```

实现细节（语言判定、占位符重建、缓存、AI 提示词）见 [docs/translate.md](docs/translate.md)。

## 数据与凭据

- 数据库：`~/Library/Application Support/BunMail/mail.db`
- 附件：`~/Library/Application Support/BunMail/attachments/<accountId>/<messageId>/`
- 更新包：`~/Library/Application Support/BunMail/updates/`
- 账号凭据：macOS 钥匙串，service = `com.bunmail.desktop`，account = 邮箱地址
- 账号备份：只写入用户在保存面板里选择的 `.bmail` 路径；加密密码不保存。文件包含登录凭据和 AI 翻译的 API Key，请和邮箱密码一样妥善保管
- AI Key：同一 service，每个供应商一个 account：`translate:ai:deepseek`、`translate:ai:minimax`、
  `translate:ai:custom`；删除：`security delete-generic-password -s com.bunmail.desktop -a translate:ai:deepseek`。
  升级前只有一个 `translate:ai`，首次读取设置时自动迁到它对应的供应商槽位
- 通知设置：存在 `mail.db` 的 `kv` 表里（key = `notifications`），只有开关和时段，不含任何凭据

重置某个账号：

```bash
# 先退出 Bun Mail
rm -rf "$HOME/Library/Application Support/BunMail"
security delete-generic-password -s com.bunmail.desktop -a you@gmail.com
```

邮件内容只在本机与邮箱服务商之间传输：正文渲染、搜索、线程聚合都在本地完成，不会上传到
任何第三方。例外是明确触发的外部请求——翻译会把对应段落发给 Google（或你配置的代理 / AI
服务），远程图片会访问图片所在域名，发件人头像会请求发件人域名，检查更新会读取 GitHub Release。

## 同步机制

1. 账号启动：TLS 连接 → `LIST` 文件夹 → `SELECT INBOX` → 记录 `uidValidity/uidNext`；
2. 首次同步：从 `max(1, uidNext - 上限):*` 开始拉邮件头，也就是最新的 `BUN_MAIL_HEADER_LIMIT` 封（默认 2000；文件夹不超过上限时等价于 `1:*`），同时取回 `BODYSTRUCTURE`（只含元数据）；正文按需 `BODY.PEEK[]`；
3. 增量：从 `uidNext` 开始拉新邮件头；`UIDVALIDITY` 变化时清空该文件夹并重建。游标只前进不后退：服务器不给 UIDNEXT、或 UIDNEXT 落后于已经发过的 UID 时，都不会把游标拉回去；只有本地还没有的邮件才算新邮件，重复拉到的不算（`n:*` 从最高 UID 之后开始只会把最后一封再返回一遍）；
4. **IDLE**：连接空闲后自动进入 IDLE；服务器推送 `EXISTS` / `EXPUNGE` / `FLAGS` 时立即做增量同步或本地标志位更新；每 25 分钟重启一次 IDLE，10 分钟做一次兜底轮询；
5. **后台同步**：INBOX 完成后顺序同步 Sent/Drafts/Trash/Archive，每个文件夹取最近 300 封；
6. 其他文件夹：首次打开时触发一次按需同步，随后重新选中 INBOX，保证 IDLE 继续监听新邮件；
7. **列表预览**：前端对当前页没有摘要的会话调用 `/api/previews`，服务端只拉 `BODY[1]<0.1600>`（必要时尝试 `1.1` / `TEXT`），提取纯文本后写库；
8. 正文：打开邮件时拉取完整 MIME，解析 HTML/文本/附件，写入 `message_body` 与 `attachment`；
9. 线程：`References` / `In-Reply-To` + `message_ref` 映射聚合；
10. 搜索：正文或预览写入后更新 FTS5 索引。
11. **新邮件通知**：INBOX 同步存进新邮件时（该文件夹的首次同步只是回填，不算新邮件），Bun sidecar 按通知设置在 stdout 写一行 `@@BUNMAIL-NOTIFY {json}`，Tauri 外壳读到后用 `UNUserNotificationCenter` 弹横幅（「消息通知」开关），需要声音时把系统提示音 `Ping` 作为通知自带的声音交给 macOS 和横幅一起播放（「声音提示」开关和声音时段）；只开声音不开横幅时由外壳进程自己播放；窗口隐藏或 WebView 被回收时同样有效。
    **程序坞角标**：「未读数量角标」打开时，sidecar 在统一收件箱未读数变化后（任何同步或标志位事件都会触发，300 ms 合并）向 stdout 写一行 `@@BUNMAIL-BADGE {"count":n}`，外壳把它设成 Dock 图标的角标（`NSApp.dockTile.badgeLabel`）；关闭时写 `count: 0` 清空。角标只在通知权限获准时由系统绘制。
12. **正文预取**：只拉正文文本部分（`BODY.PEEK[part]`，自行解码 base64 / quoted-printable 和字符集），写入 `message_body` 并按结构登记附件占位行（没有文件）。触发点：账号连接完成后的最新 30 封、新到的邮件、前端对当前列表页前 30 个会话的 `/api/prefetch`。每封邮件在同一个队列里占一轮，有用户操作在等时不再排下一封；草稿不预取（重开草稿需要完整邮件头和附件）。结构是头同步时一并存下的；更早同步进来的邮件没有结构，预取它之前先单独取一次 `BODYSTRUCTURE`。
13. **附件按需下载**：`GET /api/attachments/:id` 发现本地没有文件时，只拉该附件对应的 MIME part，落盘后返回。阅读器把正文里的 `cid:` 图片指向 `GET /api/attachments/:id?inline=1`，所以内联图也是点开时才下载。
14. **对账**：每次同步之后，对账步骤先 `UID SEARCH ALL` 列出服务器上这个文件夹现有的 UID（文件夹不超过 5000 封时）：本地有、服务器没有的删掉；服务器有、本地没有且落在已同步范围内的补拉邮件头（服务器 UIDNEXT 落后于实际发出的 UID、别的客户端移入邮件、APPEND 与 FETCH 竞争都会造成漏收）。标志位另外比对：支持 CONDSTORE 时用 `CHANGEDSINCE` 只取变化的部分，否则按 500 个 UID 一批取 `FLAGS`，把已读 / 星标 / 已回复的差异写回本地。连接完成和手动刷新时立即比对标志位，其余每 5 分钟一次；IDLE 期间服务器不带 UID 的标志位通知也会触发一次比对。

前端通过 SSE（`/api/events`）接收账号、文件夹和同步状态变化；每次同步（连接、IDLE 推送、轮询、打开文件夹、手动刷新）只要存进了新邮件就会推送 `mail` 事件，列表随即刷新，不需要轮询。

## 环境变量

同步与运行时：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `BUN_MAIL_PORT` | `43117` | 本地 API 端口 |
| `BUN_MAIL_DATA_DIR` | `~/Library/Application Support/BunMail` | 数据目录 |
| `BUN_MAIL_IDLE` | `1` | `0` = 关闭 IDLE，只用轮询 |
| `BUN_MAIL_IDLE_DELAY_MS` | `1000` | 连接空闲多久后进入 IDLE |
| `BUN_MAIL_MAX_IDLE_MS` | `1500000` | 每 25 分钟重启一次 IDLE |
| `BUN_MAIL_POLL_MS` | `600000` | IDLE 开启时的兜底轮询；无 IDLE 时固定 60 秒 |
| `BUN_MAIL_HEADER_LIMIT` | `2000` | 首次同步最多回填多少封 |
| `BUN_MAIL_BACKGROUND_SYNC` | `1` | `0` = 不同步 Sent/Drafts/Trash |
| `BUN_MAIL_SECONDARY_LIMIT` | `300` | 每个后台文件夹同步最近多少封 |
| `BUN_MAIL_PREFETCH` | `30` | 每次触发预取多少封邮件的正文（只取正文文本，不含附件）；`0` = 关闭预取 |
| `BUN_MAIL_FLAG_RECONCILE_MS` | `300000` | 多久比对一次本地与服务器的标志位（已读 / 星标 / 已回复）；`0` = 只在连接和手动刷新时比对 |
| `BUN_MAIL_HIDDEN_CACHE_TRIM_MS` | `600000` | 窗口隐藏多久后清空图片 / 图标 / 翻译缓存；`0` = 不清 |
| `BUN_MAIL_IDLE_SWEEP_MS` | `30000` | 空闲清扫间隔（清缓存、唤醒后重连） |
| `BUN_MAIL_GOOGLE_TRANSLATE_URL` | Google 官方端点 | 替换翻译端点，用于自建代理 |

更新：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `BUN_MAIL_UPDATE_FEED` | GitHub Release 的 `latest.json` | 更新源 |
| `BUN_MAIL_UPDATE_AUTO` | `1` | `0` = 关闭自动检查 |
| `BUN_MAIL_UPDATE_INTERVAL_MS` | `21600000`（6 小时） | 自动检查间隔 |
| `BUN_MAIL_UPDATE_STARTUP_DELAY_MS` | `5000` | 启动后首次检查延迟 |
| `BUN_MAIL_UPDATE_VERIFY` | `1` | `0` = 跳过下载校验（不建议） |

Tauri 启动 sidecar 时还会注入 `BUN_MAIL_APP_VERSION`、`BUN_MAIL_APP_BUNDLE`；调试外壳可用
`BUN_MAIL_BUN` 指定 Bun 可执行文件。

## 构建与发行

```bash
bun run build          # 构建前端 + 编译 Bun sidecar
bun run tauri build    # 打包 .app / dmg
```

### 正式发行包（Developer ID 签名 + 公证）

```bash
scripts/build-production-app.sh                      # 完整：签名 + 公证 + zip + dmg
scripts/build-production-app.sh --skip-notarization  # 只签名（本地验证 / 协议未就绪时用）
scripts/build-production-app.sh --ad-hoc             # ad-hoc 签名，不需要开发者证书
```

产物在 `dist/release/`：

- `Bun Mail.app`：Developer ID 签名、启用硬化运行时；Bun sidecar 额外带 JIT 权限
- `Bun Mail.zip`：分发用压缩包（用 `ditto` 打包，保留公证票据）
- `Bun Mail.dmg`：带 Finder 布局的 UDZO 镜像，已签名（完整模式下还会公证并装订票据）
- `latest.json`：自动更新清单，指向同目录的版本化 DMG

签名身份从钥匙串里的 `Developer ID Application` 证书自动挑一个，署名时用 SHA-1 指纹以
避开同名证书的歧义（可用 `BUNMAIL_CODESIGN_IDENTITY` 指定）；公证凭据读取钥匙串 profile
`NOTARY_KEYCHAIN_PROFILE`（默认 `DerekNotary`）。每次构建会把 `BUILD_NUMBER` 文件里的数字
+1 写进 `CFBundleVersion`（该文件不进 git）。其余可调项见
`scripts/build-production-app.sh --help`。

### 自动更新与发布

App 侧：

- 菜单栏「Bun Mail」→「检查更新…」；启动约 5 秒后自动检查，之后每 6 小时一次
- 菜单栏「Bun Mail」→「重新启动」：先停掉 Bun sidecar 再完整退出进程，然后重新拉起 App，菜单或后台同步异常时用它重置
- 状态显示在窗口标题栏红绿灯右侧：检查中 / 发现新版本 / 下载进度 / 已安装待重启
- 有新版本时点「更新」自动下载并安装；装好后按钮变成「重启完成安装」，点击后自动重启到新版本
- 检查失败时显示红色提示，点右侧 × 关闭

| 发现新版本 | 已安装待重启 | 检查失败 |
| --- | --- | --- |
| ![](docs/update-available.png) | ![](docs/update-installed.png) | ![](docs/update-error.png) |

更新源是 GitHub Release 里的 `latest.json`，App 读取
`https://github.com/derekLee999/bun-mail/releases/latest/download/latest.json`。该地址走
Release 资产重定向，不消耗 GitHub API 限流、也不需要任何凭据。下载后先校验 SHA-256，再用
Gatekeeper 确认 DMG 与 App 的公证状态，然后挂载、替换、卸载；旧版本进程在重启前继续可用。

版本号采用 CalVer（`YY.MM.PATCH`），规则、版本源和工具命令见
[docs/versioning.md](docs/versioning.md)。`shared/version.ts` 是唯一的版本来源，
`package.json`、Tauri 配置和 Cargo 清单由脚本同步，不要手工分别修改。

发布带更新能力的版本：

1. 在实际发布日运行 `bun run version:bump`（按 `Asia/Shanghai` 日期与最近正式标签计算
   版本并同步清单），然后编写 `docs/releases/<版本>.md`。
2. 运行测试并提交、推送 `main`。
3. 运行 `scripts/build-production-app.sh` 完成签名、公证和打包；它只校验版本，
   不会递增版本号，并会生成 `dist/release/latest.json` 与
   `dist/release/Bun-Mail-<版本>.dmg`。
4. 运行 `bun run release:publish`：脚本会创建/推送 `v<版本>` 标签、创建或续传 GitHub
   Release、上传 DMG 和 `latest.json`，并验证公开的更新清单。发布失败时直接重跑该命令，
   不要再次运行 `version:bump`。

在全新环境首次准备前可运行 `bun run version:check` 确认所有清单与唯一版本源一致；
`bun run version:next` 只查看按今天计算的下一个版本，不写文件。

> 自动更新从 0.1.1 开始提供；更早的安装包需要手动装一次。

## 测试与验证

```bash
bun test
```

### 自动化测试

- `bun test`：485 个测试通过（53 个文件、1806 个断言），覆盖线程聚合、FTS 搜索、未读筛选与统一收件箱未读计数、MIME 解析/生成、MIME 结构解析与传输解码、正文预取与附件按需下载、SMTP 会话与认证错误、XOAUTH2 编码、邮箱 UIDNEXT 缺失、首次同步取最新邮件窗口、同步游标与新邮件计数、同步后广播新邮件事件、列表预览提取、图片偏好、文件夹显示名/角色、账号单击展开与双击折叠、显示名称/发件人名称回退、provider 预设与自定义服务器校验、`.bmail` 加密往返/篡改检测/账号校验/AI 翻译段往返、AI 翻译配置备份导出与恢复、Microsoft id_token 解析、IDLE 参数、草稿 APPEND/替换/对账、红旗映射、LRU 缓存，以及语言判定、占位符重建、Google 响应解析与批处理、AI 端点与响应解析、更新 feed 与校验、开机自启 LaunchAgent 的写入/校验/删除、正文除签名外的内容判定、声音时段校验与归属、通知设置存取、新邮件通知内容、程序坞角标请求行、Reply-To 解析与按需补读、`\Answered`、地址头里的编码字解码、标志位对账（CONDSTORE 增量、分批取标志位、删除与补漏、UIDVALIDITY 变化）、移动 / 归档 / 垃圾 / 恢复 / 清空垃圾箱、批量操作逐项结果、回复全部收件人规则、转发引用与附件取舍、`cid:` 图片映射、列表多选区间、批量栏与右键菜单动作、错误码与通知结构、界面语言下的文件夹名与日期分组、空闲回收策略与睡眠判定
- `bunx tsc`（服务端 + 前端）：通过
- `bun run check:i18n`：各语言字典键一致，web/src 里用到的每个键在每种语言里都存在
- `bun run build`：前端 + 约 86 MB 的 Bun sidecar
- `bunx tauri build --debug`：`.app` 与 `.dmg` 打包成功，sidecar 位于 `Contents/MacOS/bun-mail-server`
- `scripts/build-production-app.sh --skip-notarization`：`.app` / `.zip` / `.dmg` 全部产出，
  Developer ID 签名、硬化运行时、sidecar JIT 权限、`codesign --verify --deep --strict` 均通过

### 集成与端到端

- GreenMail IMAP IDLE：另一个 IMAP 会话 `APPEND` 后 **810 ms** 入库（兜底轮询是 10 分钟）
- GreenMail 预览/后台同步：纯文本、multipart/alternative、Sent 后台同步均通过
- 本地假 SMTP 服务器：发信命令、认证失败提示、收件人拒绝和点号转义
- 翻译：真实请求 Google `translate_a/t`，英文 → 简体中文（主题与正文），链接和粗体保留；切换目标为英语后中文邮件反向翻译；简繁判断与失败重试有单元测试
- AI 翻译：用 DeepSeek `deepseek-flash` 通过设置页测试并启用，正文/主题改走 AI；清除配置后自动回退 Google；密钥从钥匙串删除
- 检查更新（本地 feed）：0.1.1 检测到伪造的 0.1.2 → 下载 45 MB → SHA-256 / Gatekeeper 校验 → 安装 → 按钮变「重启完成安装」→ 点击后以 0.1.2 重新启动
- 检查更新（真实 GitHub Release）：模拟旧版本 0.0.9 → 从 `releases/latest/download/latest.json` 读到 0.1.0 → 下载已公证的官方 DMG 并安装成功
- 自动检查：启动延迟 + 定时器两条路径都验证过
- 开机自启：在已安装的 App 里打开开关 → 写入并 `plutil -lint` 校验真实登录项 → `launchctl bootstrap`
  后系统按 `RunAtLoad` 执行 `open`，App 未运行时能从冷启动拉起（sidecar 正常监听）；关闭开关后
  plist 与 launchd 任务都被移除，App 继续运行、默认保持关闭
- 通知设置：开发服务器 + 演示数据实测「消息通知」「声音提示」开关、声音时段
  （20:00 → 03:00 保存为跨天；清空一个时间时出现红色提示，服务器保持原时段）和「发送测试通知」。
  已安装的 App 用独立数据目录实测：sidecar 写出通知请求行，外壳弹横幅并让 macOS 随横幅播放 `Ping`，
  系统通知中心记录到通知的标题和正文
- 通用设置分组与程序坞角标：开发模式实测「基础 / 通知」两组、「未读数量角标」开关
  （打开后 sidecar 写出 `@@BUNMAIL-BADGE {"count":1}`）和筛选按钮「全部 ↔ 未读」两态；
  打包产物里不含「测试」卡片
- 正文预取与附件按需下载（真实账号）：用正式数据库的副本起临时 sidecar，Gmail / QQ / 163
  头同步都取回并保存了 BODYSTRUCTURE；连接后每个账号预取最新 30 封的正文；预取邮件的正文接口
  直接返回本地内容；`GET /api/attachments/:id` 按 part 下载到磁盘（729 字节 PNG），再次请求从磁盘返回。
  build 62 安装后核对正式数据库：4 个账号各自预取了收件箱最新 30 封（只有 12 封的账号是 6 封），
  正文写入 `message_body`，附件按结构登记为占位行
- 第一、二梯队功能（真实账号 + 本地 GreenMail）：用正式数据库的副本起临时 sidecar 验证——
  163 重新拉取 152 封邮件头后 11 封带 `Reply-To`（GitHub 的 `reply+…@reply.github.com`、CleanShot 的 `hello@cleanshot.com` 等）；
  对账在 163 收件箱里清掉 14 封服务器上已删除、本地仍显示的邮件，在「已删除」里补回一封漏掉的邮件；
  另一个 IMAP 会话改已读 / 未读后对账跟上（163 去掉 `\Seen` 要几秒才对其它会话可见）；
  把「已删除」里的一封邮件移到「订阅邮件」再移回（163 不支持 `MOVE`，走 `COPY` + 删除并按 UIDPLUS 映射更新本地行），
  归档时在服务器上新建「归档」文件夹、移入再移回并删除该文件夹，服务器状态复原；
  按 part 下载 `cid:` 内联图（`GET /api/attachments/:id?inline=1`）；旧邮件的 `Reply-To` 按需补读。
  界面在本地 GreenMail（IMAP + SMTP）上用 ego-browser 实测：多选（复选框、`Shift` 区间、`⌘` 点击、`Esc`）、
  批量已读 / 垃圾 / 恢复、阅读器归档与「移动到…」文件夹列表、删除到「已删除」与清空垃圾箱、
  全部回复的收件人与抄送、转发的主题 / 引用头 / 附件、`cid:` 图片显示、「已回复」标记、941px 窄窗口下的工具栏

### 界面与资源

- 收件箱、阅读器、写信（富文本 / 抄送密送 / 附件 / 内联图片 / 草稿）、添加账号、翻译按钮/提示/设置/原文切换、AI 设置表单
- 草稿流程：写邮件 → 存草稿 → 草稿箱出现/更新同一份 → 写邮件回显收件人、密送、主题、正文 → 关闭窗口不保存 → 删除后列表清空
- 列表日期分组：用受控数据集实测「今天 / 昨天 / 本周 / 十一月 / 十月 / 2025年十二月」的标题与顺序；
  跨周边界（今天为周一）、跨月昨天、跨年份月份均有单元测试
- 内存：静置 3 分钟 footprint 稳定（无泄漏）。关窗后 App 继续后台收信，但会按空闲时间回收：
  窗口隐藏、最小化、被其他 App 遮挡或切到后台后，10 分钟清缓存、20 分钟重载后台 WebView
  （恢复时自动回到原会话/滚动位置，写信、弹窗或图片灯箱打开时不重载）。IMAP 连接不按后台时长断开——
  它就是后台收信的那条线，窗口关着也一直保持连接。实测整组进程从旧版关闭窗口 12 小时后的约 505 MB
  降到约 180–200 MB；
  窗口打开时 WebContent 也由 106 MB 降到 82 MB（去掉与原生玻璃重复的整屏 backdrop-filter）。
  详见 [docs/memory.md](docs/memory.md)

**未验证**：真实 Gmail / QQ / 163 账号登录与真实发信（需要授权码）；真实账号上的草稿
APPEND/替换（会改动服务器「草稿箱」，目前用本地模拟 IMAP 与单元测试覆盖）；连续两个正式版本
之间的真实自更新（本机用本地 feed 和已发布的 0.1.0 Release 验证了检查、下载、安装、重启全流程）；
系统通知横幅的实际弹出（要在 macOS 的授权询问里点「允许」；已验证到通知请求被系统记录、提示音已播放）。

### IDLE 冒烟测试（可选）

需要 Java 和 GreenMail：

```bash
java -Dgreenmail.setup.test.all -Dgreenmail.users=test:test@localhost \
  -Dgreenmail.hostname=127.0.0.1 -jar greenmail-standalone.jar
BUN_MAIL_IDLE=1 bun run scripts/idle-smoke.ts
bun run scripts/preview-smoke.ts
```

## 已知限制

**兼容性**

- 目前只有 Outlook 使用 OAuth2，未成功注册和订阅Azure,因此Outlook邮箱还未经过验证；
- Gmail 仍用应用专用密码，自定义 IMAP 使用服务商提供的密码或授权码。
  仅构建 macOS 版本。
- 收件人补全、联系人建议、模板、定时发送、撤销发送尚未实现。
- 无稍后处理、无标签体系、无规则/过滤器；自定义文件夹只能显示，不能新建 / 重命名 / 删除。

**同步**

- IDLE 依赖服务器支持；不支持 IDLE 的服务器会回退到轮询（约 60 秒）。
- 非 INBOX 文件夹首次打开才同步，不做后台全量同步；后台只同步各文件夹最近 300 封。
- 在别的设备上改的已读 / 星标要等下一次同步才反映：没有 IDLE 的服务器（163）每分钟轮询一次，有 IDLE 的服务器在收到新邮件、发生删除或 10 分钟兜底轮询时对账；IDLE 期间别的客户端改标志位，多数服务器不会推送。
- 对账只覆盖已经同步过的文件夹；非 INBOX 文件夹仍然只在连接后和首次打开时同步。
- 归档会把邮件移到账号的「归档」文件夹，账号没有这个文件夹时在服务器上新建一个（名字固定为「归档」）；Gmail 没有归档文件夹，归档等于把收件箱里的副本移进「所有邮件」。
- 移动邮件优先用 IMAP `MOVE`，服务器不支持时退回 `COPY` + 删除；服务器没有返回新 UID 时按 `Message-ID` 在目标文件夹里找，找不到就先从本地移除再同步目标文件夹。
- 列表预览是启发式解析 `BODY[1]`；极端 MIME 结构可能没有预览，必要时可以改用
  BODYSTRUCTURE 精确定位文本 part。

**通知**

- 系统通知需要用户授权：消息通知默认开启，所以首次启动（或第一次弹通知）时 macOS 会询问；
  拒绝后要去「系统设置 › 通知」里允许 Bun Mail，设置页「测试」一行会给出提示。
- 提示音是系统自带的 `Ping`（`/System/Library/Sounds/Ping.aiff`），不随应用打包。有横幅时，
  声音作为通知自带的声音由 macOS 和横幅一起播放，两者不会一前一后；只开「声音提示」而关掉
  「消息通知」时，由应用进程自己播放。所以这两个开关互不影响。
- 横幅的声音由系统播放：在「系统设置 › 通知 › Bun Mail」里关掉「播放通知声音」后，横幅不再出声
  （只开「声音提示」、不开横幅时不受影响）。
- 只有 INBOX 的新邮件会通知；没有通知分组，点击横幅只会激活应用。

**写信与草稿**

- 草稿同步依赖 IMAP APPEND；账号离线时「存草稿」只写入本地 SQLite，下次连接成功后自动补传。
  个别服务商（例如 Gmail）对 Drafts 文件夹的 APPEND/删除语义可能产生额外的「所有邮件」副本。
- 「已发送」副本依赖 IMAP APPEND；服务器没有 Sent 文件夹或连接不可用时，邮件已经发出但本地
  不会出现副本。如果服务商已经自动保存到「已发送」，再 APPEND 可能产生一份重复副本。
- 富文本编辑基于 contenteditable + `document.execCommand`，不做服务端 HTML 清洗；粘贴的
  复杂网页样式可能被带进正文。
- 附件单封上限 20 MB、合计 25 MB；内联图片单张 8 MB，正文图片与附件合计 25 MB。

**界面与资源**

- 「显示图片」按单封邮件记忆，不会自动对同一发件人的其他邮件放行；`cid:` 内嵌图片已映射到本地附件，
  但正文里写在 CSS `background-image` 里的 `cid:` 不会处理。远程图片代理只允许 http/https、单张 4 MB 以内，并拒绝内网/回环地址。
- 账号头像保存为 192×192 的 JPEG data URL，文件选择框由 Tauri 调用 macOS `NSOpenPanel`；
  头像只取域名 favicon，不抓取个人照片/BIMI。
- 数据库和附件未加密（依赖 FileVault）；不要在没有磁盘加密的机器上存敏感邮件。

**多语言**

- 界面语言跟随系统或由设置指定（简体中文 / English）；菜单栏是启动时建的，切换语言后要重启才生效，文件面板和报错立即生效。
- IMAP / SMTP / TLS 等第三方库的报错原文是英文，界面只翻译外层文案（例如「发件失败：…」）；这类原文会原样显示。
- 发信内容（转发头、回复引用）按写信时的界面语言生成；已保存的草稿不会因为之后切换语言而改写。

**安全**

- `tauri.conf.json` 中仍是 `csp: null`，尚未启用 CSP；正式包已签名并公证。
- 凭据通过 `security -i` 的标准输入写入（`-X` 十六进制），不放在命令行参数里，`ps` 看不到；
  超过单行长度上限的密钥（例如 Microsoft 登录令牌）拆成 `<账号>#<n>` 分片存储，写入后会读回校验。
- 账号迁移的 `.bmail` 备份是唯一会把账号凭据和 AI 翻译 API Key 写入普通文件的流程；文件已用用户密码加密，仍应按敏感文件保管。

**翻译**

- 依赖 Google 的非官方网页接口，没有 API key、没有 SLA；大陆网络需要代理或自建转发。
  语言判定是脚本启发式，拉丁语系之间可能混淆；主题/摘要太短时不显示按钮。
- AI 翻译的质量和延迟取决于所配置的模型；模型返回的占位符/JSON 不合法时该次请求会回退
  Google。未启用 AI 时不会读取 Keychain，也不会访问 AI 服务。
- 翻译是 thread 级、按需触发的；不会自动翻译，也不翻译列表摘要行。

## 路线图

1. 文件夹全量后台同步、文件夹新建 / 重命名 / 删除
2. Gmail OAuth2（不再依赖应用专用密码）
3. 稍后处理、标签、规则
4. 联系人补全、模板、定时发送、撤销发送
5. CSP 与更严格的进程沙箱

## 故障排查

| 现象 | 处理 |
|---|---|
| `EADDRINUSE 43117` | 先退出另一个 `bun run dev` / Tauri 实例 |
| Gmail 认证失败 | 确认用的是应用专用密码（16 位），不是 Google 密码 |
| Outlook 提示 client ID / AADSTS | 设置 → 账户登录 检查 Azure 应用的 client ID，并确认已启用公共客户端流与 IMAP / SMTP 权限 |
| iCloud 认证失败 | 确认双重认证已开启，并用 Apple 账号页面生成的 App 专用密码，不是登录密码 |
| 其他邮箱连不上 | 核对主机名、端口和加密方式；143 端口通常配 STARTTLS，993 配 TLS |
| 163 提示 Unsafe Login | 确认网页端已开启 IMAP；客户端会自动发 `ID`，仍失败请重新生成授权码 |
| 发信提示认证失败 | 确认该邮箱已开启 SMTP；Gmail 用应用专用密码、QQ/163 用授权码；收信与发信通常共用同一份凭据 |
| 发信提示找不到发件服务器 | 检查网络/代理是否拦截 465 端口；客户端使用隐式 TLS |
| 检查更新失败 | 确认能访问 GitHub；公司网络或代理可能拦截 `releases/latest/download` |
| open 调试 App 后一直“无法连接本地服务” | debug 外壳会依次尝试 `~/.bun/bin/bun`、`/opt/homebrew/bin/bun`、`/usr/local/bin/bun`；仍找不到时可用 `BUN_MAIL_BUN=/path/to/bun open ...` |
| Tauri 构建报 rustc 版本低 | 项目已锁 `1.100.1`；执行 `rustup toolchain install 1.100.1` |
| 钥匙串弹窗 | 首次读写凭据时允许 `security` 访问 |
| 界面空白 | 确认 API 在 `http://127.0.0.1:43117/api/health` 可访问 |

## 许可证

本项目以 **GPL-3.0-or-later**（GNU General Public License v3.0 或更新版本）发布，全文见
[LICENSE](LICENSE)。

你可以自由使用、修改和再分发；分发修改后的版本时需要同样以 GPL 开放源代码，并且不提供
任何担保。项目只用于管理自己的邮箱，不包含绕过服务商授权、破解第三方软件的功能。
