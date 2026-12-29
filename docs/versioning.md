# 版本号与发布管理

本项目使用 CalVer（Calendar Versioning），版本号格式为 `YY.MM.PATCH`。
本文说明版本号规则、唯一版本源、工具命令和正式发布流程。

## 版本号规则

- `YY`：发布年份的后两位（2026 年为 `26`）。
- `MM`：实际发布月份，1–12，不写前导零。
- `PATCH`：当月正式发布序号，从 `0` 开始；**同一个自然月内**无论功能、优化还是修复，
  都只递增 `PATCH`。
- 进入新的自然月或自然年时，更新 `YY`、`MM`，把 `PATCH` 重置为 `0`。
- 版本号基于**实际发布日期**，日期统一按发布时区 `Asia/Shanghai` 计算；不是开发日期、
  提交日期或构建日期。
- 未正式发布的开发、测试和构建不会自动递增版本号；已正式发布的版本号不得重复使用。
- Git 标签使用 `vYY.MM.PATCH`（例如 `v26.12.0`），应用内展示、更新清单和安装包使用
  不带 `v` 的版本号（例如 `26.12.0`）。

本项目没有 Alpha / Beta / RC 预发布渠道；发布脚本只产出正式 CalVer 版本。
如果将来启用预发布渠道，需要同时扩展 `scripts/calver.ts` 和
`src/update/feed.ts` 的版本比较，确保预发布版本排在同号正式版本之前。

### 从 SemVer 迁移

切换到 CalVer 之前的标签（`v0.x`、`v1.x`）不参与递增计算，也**不会修改历史标签与
历史 Release**。`26.12.0` 是第一个 CalVer 正式版本（2026-12-29）。
旧安装包通过现有的数值版本比较即可升级：`26.12.0` 的 `[26, 12, 0]` 大于 `0.3.0` 的
`[0, 3, 0]`。

## 唯一版本源

公开版本号只在 `shared/version.ts` 的 `APP_VERSION` 中定义一次，其余位置由脚本生成或
读取：

| 位置 | 用途 | 生成方式 |
| --- | --- | --- |
| `shared/version.ts` | **唯一版本源** | 手工运行 `version:sync` / `version:bump` 时更新 |
| `package.json` | 项目清单 | `version:sync` 同步 |
| `src-tauri/tauri.conf.json` | Tauri 打包版本 / `CFBundleShortVersionString` | `version:sync` 同步 |
| `src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` | Rust 包版本 | `version:sync` 同步 |
| `src/config.ts` | sidecar 的默认版本 | 直接导入并转出 `shared/version.ts` |
| `scripts/make-update-feed.ts` | 更新清单中的版本与下载地址 | 直接读取 `shared/version.ts` |

`CFBundleVersion`（内部构建编号）仍由 `BUILD_NUMBER` 文件递增管理，与公开版本号分离；
该文件不进入 Git。生产构建只会读取并校验版本，不会修改版本号。

## 工具命令

```bash
bun run version:current   # 打印当前唯一版本源中的版本
bun run version:next      # 按今天（Asia/Shanghai）与最近正式标签计算下一个版本，不写文件
bun run version:bump      # 计算下一个版本并写入唯一源、同步所有清单（可重复执行）
bun run version:sync      # 按当前唯一版本源重新生成 package.json / Tauri / Cargo 中的版本
bun run version:check     # 校验唯一源格式、各清单同步状态、src/config.ts 导入方式
```

`version:bump` 读取 `origin` 的标签（通过 `git ls-remote --tags --refs origin`）；
离线时会退回到本地标签并给出警告，联网后应重新确认。标签按年份、月份、序号**数值**
比较，不按字符串排序。`version:bump` 是幂等的：如果当前版本已经是计算出的下一个版本，
只做清单同步，不会再次递增；如果发布前跨月，再次执行会按新月份计算新的正式版本。

## 正式发布流程

1. 确认功能改动、测试与类型检查通过；运行 `bun run version:check`。
2. 在实际发布日运行 `bun run version:bump`，检查版本从旧值变为目标 CalVer（通常是
   `<YY>.<MM>.0` 或同月 `+1`）。
3. 更新发布说明 `docs/releases/<版本>.md`，并检查 `git diff`。
4. 再跑一次 `bun test`、`bunx tsc`、`bunx tsc -p web/tsconfig.json`、
   `bun run check:i18n`、`bun run version:check`；如改了 `src-tauri/` 再跑 `cargo test`。
5. 提交并推送 `main`（提交信息用中文 Conventional Commits）。
6. 在干净且已推送的 `main` 上构建生产包：

   ```bash
   ./scripts/build-production-app.sh
   ```

   完整模式会签名并公证，产物在 `dist/release/`：`Bun Mail.app`、`Bun Mail.zip`、
   `Bun Mail.dmg`、`latest.json`，以及硬链接的 `Bun-Mail-<版本>.dmg`。
   构建脚本只运行 `version:check`；版本不一致会直接失败，不会自动改版本号。
7. 运行发布脚本：

   ```bash
   bun run release:publish
   ```

   脚本会再次校验版本清单、工作区干净、HEAD 已推送到 `origin/main`、DMG 与
   `latest.json` 的大小/SHA-256 一致、发布说明存在；然后创建（或复用）标签
   `v<版本>`，创建（或续传）GitHub Release，上传 `Bun-Mail-<版本>.dmg` 与
   `latest.json`，确认它是 Latest Release，并验证公开的
   `releases/latest/download/latest.json` 返回本次版本。新建标签前还会按当前
   发布日重新计算一次版本，准备版本与当天应发布的版本不一致时直接拒绝。

可用 `bun run release:publish --dry-run` 只做检查并打印将执行的命令；
`--notes-file <path>` 可指定其他发布说明文件。

### 失败重试与并发

- 发布失败（网络、上传中断、GitHub 暂时不可用）后，**直接重新运行
  `bun run release:publish`**，不要再次运行 `version:bump`。脚本会复用已指向 HEAD 的
  标签，补齐 Release 资产并校验，不会消耗新的发布序号。
- 如果标签已存在但指向另一个提交，脚本会拒绝发布，避免重复使用版本号。
- 两个发布者同时准备同一个版本时，最终以远端标签为唯一准入：只有标签指向本次 HEAD
  才能创建 Release；另一方的发布会被拒绝，需要重新运行 `version:bump`。
- 如果发布前已经跨月，请重新 `version:bump` 并重新构建，不要发布上个月的版本。

## 自动更新兼容性

`src/update/feed.ts` 的 `parseVersion` / `compareVersions` 按三段数字比较，天然支持
CalVer：

- `27.10.0 > 27.9.0`（月份 10 大于 9）
- `26.12.10 > 26.12.9`（序号 10 大于 9）
- `27.1.0 > 26.12.99`（跨年）
- 旧版 `0.3.0` 会收到 `26.12.0` 的更新

这些情况由 `tests/calver.test.ts` 和 `tests/update.test.ts` 覆盖。更新清单里的
`version`、`download.url` 和标签必须与 `shared/version.ts` 一致，否则发布脚本拒绝上传。
