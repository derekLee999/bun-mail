# AGENTS.md

本文件给在本仓库里工作的 AI 编程助手看：先读这里，再按需读 `README.md` 和 `docs/`。
如果这里的规则和 `README.md` 冲突，先问维护者，不要自行取舍。

## 1. 项目概览

Bun Mail 是 macOS 上的本地优先多账号 IMAP 邮件客户端（GPL-3.0-or-later），由三个进程组成：

| 进程 | 代码 | 职责 |
|---|---|---|
| Tauri 壳（Rust + Objective‑C 小桥） | `src-tauri/` | 窗口、菜单、系统通知、程序坞角标、文件面板、开机自启、隐藏窗口后的 WebView 重载；启动并守护 sidecar |
| Bun sidecar（HTTP API + SSE） | `src/`、`shared/`，编译为 `bun-mail-server` | IMAP / SMTP、SQLite（WAL + FTS5 trigram）、翻译、自动更新；监听 `127.0.0.1:43117` |
| WebView 前端（React 19 + Vite 8） | `web/` | 三栏界面、写信、设置、弹窗 |

进程间通信：

- **前端 ↔ sidecar**：HTTP JSON API + `GET /api/events`（SSE，事件类型 `mail` / `thread` / `status` / `update` / `refresh_token` / `disabled`）。状态变化由 sidecar 的 `broadcast()` 推送，前端不轮询。
- **前端 ↔ 壳**：Tauri `invoke` 命令，定义在 `src-tauri/src/lib.rs`：`set_app_locale`、`set_app_theme`、`shell_visibility`、`set_reload_guard`、`pick_image`、`save_accounts_file`、`pick_accounts_file`、`request_notification_permission`、`notification_permission_state`、`notification_badge_state`、`restart_to_update`。
- **sidecar → 壳**：sidecar 在 stdout 写 `@@BUNMAIL-NOTIFY {json}` / `@@BUNMAIL-BADGE {"count":n}` 行来请求系统通知和程序坞角标；stdout 上其余内容都是日志。

## 2. 环境要求

- macOS 13+（只构建 macOS，当前产物为 Apple Silicon `aarch64-apple-darwin`）
- Bun 1.4+
- Node 26（Vite / tsc / Tauri CLI）
- Rust 1.100.1（`src-tauri/rust-toolchain.toml` 已锁定，rustup 会自动选用）+ Xcode Command Line Tools（编译 `src-tauri/src/notifications.m`）

## 3. 常用命令

| 目的 | 命令 |
|---|---|
| 安装依赖 | `bun install` |
| 开发：API + Vite（浏览器开 <http://localhost:5173>） | `bun run dev` |
| 开发：完整 Tauri 应用 | `bun run tauri dev` |
| 只跑 sidecar | `bun run dev:server`（watch）或 `bun run start` |
| 单元测试 | `bun test` |
| 类型检查 | `bunx tsc`；前端 `bunx tsc -p web/tsconfig.json` |
| i18n 键检查 | `bun run check:i18n` |
| Rust 壳测试 | `cd src-tauri && cargo test` |
| 构建前端 + sidecar | `bun run build` |
| 生产包（签名 + 公证 + zip + dmg） | `scripts/build-production-app.sh`（`--skip-notarization` / `--ad-hoc` / `--help`） |

注意事项：

- `bun run dev` 和 `bun run tauri dev` 都占用 `127.0.0.1:43117`，不要同时启动。
- 提交前至少跑通：`bun test`（当前 438 个用例 / 49 个文件）、`bunx tsc`、`bunx tsc -p web/tsconfig.json`、`bun run check:i18n`；改过 `src-tauri/` 再跑 `cargo test`。
- 仓库没有 ESLint / Prettier / Biome / rustfmt / clippy 配置：沿用现有风格，不要新增格式化工具或配置文件。

## 4. 目录结构

```
src/                 Bun sidecar
  main.ts            HTTP 路由、SSE、静态文件、发信 / 翻译 / 更新接入（路由集中在这里）
  config.ts          端口、数据目录、同步 / 回收 / 更新参数（读取 BUN_MAIL_* 环境变量）
  errors.ts          AppError 与 toNotice
  rules.ts           归档规则的存取与校验
  db/                schema.ts（表与 FTS5）、repo.ts（仓储）、index.ts（连接）
  imap/              providers.ts（预设）、manager.ts（账号运行时）、sync.ts、reconcile.ts、
                     prefetch.ts、structure.ts、read-all.ts
  smtp/              client.ts（TLS 客户端）、mime.ts（MIME 构建）
  mime/              parse.ts、preview.ts
  translate/         index.ts、google.ts、ai.ts
  update/            feed.ts、manager.ts、installer.ts
  auth/              keychain.ts、keychain-codec.ts、microsoft.ts
  accounts/          bmail.ts、transfer.ts（加密导出 / 导入）
  signatures.ts  notifications.ts  autostart.ts  idle.ts  i18n.ts  util.ts  util/lru-cache.ts
shared/              前后端共用契约：types.ts、errors.ts、providers.ts、translate.ts、notify.ts、
                     update.ts、bmail.ts、account.ts、rules.ts（归档规则的匹配逻辑）、
                     i18n/（字典）
web/                 React 前端
  src/components/    Sidebar / ThreadList / Reader / Composer / AddAccount / SettingsModal /
                     UpdateStatus / Toast 等
  src/lib/           纯逻辑与 hooks：format、thread-groups、modal-focus、session、errors、native、
                     translate/ 等
  src/api.ts         API 客户端（request 与 api.*）
  src/styles.css     全部样式
src-tauri/           Tauri 壳：src/lib.rs、src/main.rs、src/notifications.m、tauri.conf.json、
                     capabilities/
scripts/             dev.ts、build-sidecar.ts、build-production-app.sh、check-i18n.ts、
                     make-update-feed.ts、version.ts、calver.ts、release.ts、seed-demo.ts、
                     idle-smoke.ts、preview-smoke.ts
tests/               bun:test 单元测试（*.test.ts）
docs/                设计文档 i18n.md / translate.md / memory.md / versioning.md，发布说明
                     docs/releases/，以及截图
```

## 5. 代码约定

- **语言**：代码注释用英文；`README.md`、`docs/`、提交信息用中文。界面文案一律走 i18n 字典，不在代码里写死中英文。
- **TypeScript**：`strict`、ESM、2 空格缩进、双引号、分号、尾逗号；类型导入用 `import type`。
- **导入**：sidecar 用带 `.ts` 扩展名的相对路径（`../shared/types.ts`）；前端用 `@shared/*` 别名（Vite alias + tsconfig `paths`）和带扩展名的相对路径。
- **共享契约**：前后端都要用的类型、错误码、常量、字典放 `shared/`，只写一份。
- **命名**：TS 用 camelCase，数据库列用 snake_case；i18n 键是小写开头的点分路径（`list.group.today`），`errors` 区域是扁平的 `区域.snake_case`（如 `send.failed`）。
- **API 错误**：不要返回面向用户的文案。服务端抛 `AppError(code, params, status)`，路由用 `fail()` / `failFromError()` 转成 `{ "error": { "code", "params"?, "message"? } }`；`message` 只放无法翻译的第三方原文，`params` 里以 `@` 开头的值是 i18n 键。前端用 `ApiError` + `noticeText()` / `describeError()` 渲染。
- **API 路由**：都写在 `src/main.ts` 的 `startServer()` 里，用 `json()` / `fail()` / `failFromError()`；写接口（POST / PATCH / DELETE）要求 JSON content-type，来源必须在 `CORS_ORIGINS` 白名单内。
- **前端**：函数组件 + hooks；样式集中在 `web/src/styles.css`；文案用 `t("区域.键")`；弹窗接入 `useModalFocus`；设置窗口按需挂载、关闭即卸载。
- **测试**：`tests/*.test.ts`，用 `bun:test` 的 `describe` / `test` / `expect`；DOM 用 `linkedom`，React 组件用 `renderToStaticMarkup`；web 的 i18n 由 `bunfig.toml` 的 `preload` 初始化。优先写不依赖真实邮箱和网络的单元测试。

## 6. 常见改动怎么下手

- **加一个 API**：`shared/types.ts` 补类型 → `src/main.ts` 加路由 → `web/src/api.ts` 加方法 → `tests/` 补用例。
- **加一条文案**：`shared/i18n/locales/en/<区域>.json` 和 `zh-CN/<区域>.json` 同步加键（英文复数用 `_one` / `_other`，中文只有 `_other`）→ 跑 `bun run check:i18n`。
- **加一个错误码**：两种语言的 `errors.json` 加 `errors.<code>` → 服务端 `new AppError(code, params, status)`。
- **加一门语言**：按 `docs/i18n.md` 的六步走（`SUPPORTED_LOCALES`、`resources.ts`、`web/src/lib/locale.ts`、`web/index.html`、`src-tauri/src/lib.rs` 的 `SHELL_TEXT`）。
- **改版本号**：公开版本唯一来源是 `shared/version.ts` 的 `APP_VERSION`（CalVer `YY.MM.PATCH`，规范见 `docs/versioning.md`）。不要手工分别修改 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`；用 `bun run version:sync` 同步，正式发布日准备下一版本用 `bun run version:bump`，用 `bun run version:check` 校验。构建只校验不递增。`CFBundleVersion` 仍由 `BUILD_NUMBER` 文件里的数字 +1 独立管理（该文件不进 git）。

## 7. 数据与安全红线

- **不要碰真实数据目录** `~/Library/Application Support/BunMail`（`mail.db`、附件、更新包）。调试一律用 `BUN_MAIL_DATA_DIR=/tmp/<名字>`；需要演示数据时用 `scripts/seed-demo.ts`。
- **凭据只进 macOS 钥匙串**（service `com.bunmail.desktop`）。不要把邮箱密码、授权码、OAuth 令牌、AI Key 写进代码、日志、数据库、测试或提交历史；`.bmail` 备份含加密凭据，不要提交。
- 测试和文档只用假数据（如 `test@example.com`），不要出现真实邮箱地址或授权码。
- 邮件 HTML 渲染前必须过 DOMPurify；远程图片只走 `/api/image` 代理（拒绝内网 / 回环地址，单张不超过 4 MB）。
- 不要为了调试放宽 `CORS_ORIGINS`，不要把监听地址从 `127.0.0.1` 改成 `0.0.0.0`。
- 不要提交 `dist/`、`web/dist/`、`src-tauri/target/`、`src-tauri/binaries/`、`src-tauri/gen/`、`.build/`、`BUILD_NUMBER`、`data/`、`*.db`、`.env`（都已在 `.gitignore`）。

## 8. Git、构建与发布

- 主分支 `main`，远端 `origin` = `https://github.com/derekLee999/bun-mail.git`。
- 提交信息用中文 Conventional Commits：`feat: …`、`fix: …`、`chore: <版本> 发布准备`。不要 `--no-verify`，不要改写已推送的历史；本机已配置全局提交签名（SSH key），沿用即可。
- **构建不等于发布**：`scripts/build-production-app.sh` 产出 `dist/release/`（`Bun Mail.app` / `Bun Mail.zip` / `Bun Mail.dmg` / `latest.json`）后就结束。创建 GitHub Release、上传 `latest.json` 等任何对外发布动作，必须等维护者明确指示。
- **正式发布**：版本标签统一为 `vYY.MM.PATCH`。按 `docs/versioning.md` 运行 `bun run version:bump`、提交并推送 `main`、生产构建后，用 `bun run release:publish` 创建/续传 GitHub Release（脚本校验工作区干净、HEAD 已推送、资产哈希一致，并验证公开更新清单）。发布失败重试时重跑发布脚本，不要再次 bump 版本。

## 9. 延伸阅读

- `README.md`：功能、同步机制、环境变量、故障排查、已知限制
- `docs/i18n.md`：多语言字典、错误码契约、加语言的步骤
- `docs/translate.md`：翻译实现（语言判定、占位符、AI 提示词、缓存）
- `docs/memory.md`：隐藏窗口后的内存回收设计与实测
