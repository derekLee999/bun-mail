# 运行时内存分析

测量方式：`footprint <pid>` 取 `phys_footprint`（活动监视器「内存」列的口径，只算 dirty/compressed），
配合 `vmmap -summary` 看分区、`/api/health` 的 `idle` 字段看回收状态。环境为 macOS 27.2.1 / Apple Silicon
（2026-12-04 实测）。

## 结论先行

旧版本在「窗口关闭、App 继续后台收信」12 小时后，整个进程组约 **505 MB**，其中 WebContent 一个进程就占
**274.8 MB**（峰值 659 MB），而 sidecar 的 24 MB 图片缓存 + 4 MB favicon 缓存也一直留着。窗口重新打开时
没有任何回收动作。

现在分两档回收：

| 场景 | 旧版 | 新版 | 说明 |
|---|---|---|---|
| 窗口打开、刚加载收件箱 | WebContent 106 MB | **82 MB** | 去掉整屏 pane 的 `backdrop-filter`（原生玻璃已经糊过背景） |
| 不在使用 20 分钟后（关闭、最小化或被遮挡） | 505 MB / WebContent 274.8 MB | **约 180–200 MB / WebContent 89 MB** | shell 重载后台 WebView + sidecar 清缓存 |
| 页面交互峰值 | 659 MB | 199 MB（同场景实测） | 仍由大邮件正文/图片解码主导，见「未做」 |

整组进程（Tauri 壳 + sidecar + WebContent + GPU + Networking）从约 505 MB 降到约 180–200 MB，约 **60%**。
另有两个系统托管进程不随 App 回收：`com.apple.appkit.xpc.openAndSavePanelService`（用过文件面板后约 39 MB）
和 `SafariPlatformSupport.Helper`（约 19 MB）。

## 进程构成（空闲、关闭窗口后的稳态）

| 进程 | 旧版 12h（关闭窗口） | 新版刚启动 | 新版关闭窗口 + 回收 |
|---|---|---|---|
| Tauri 壳（`bun-mail`） | 38.3 MB | 31–35 MB | 33 MB |
| Bun sidecar（`bun-mail-server`） | 55.9 MB | 30–36 MB | 30 MB |
| WebKit WebContent | **274.8 MB**（峰值 659 MB） | 82 MB | 89 MB |
| WebKit GPU | 31 MB | 19–23 MB | 19 MB |
| WebKit Networking | 8.9 MB | 7 MB | 7 MB |
| SafariPlatformSupport.Helper | 19 MB | 系统托管 | 系统托管 |

旧版 WebContent 的 274.8 MB 分区：`owned unmapped (graphics)` 134 MB、WebKit Malloc 90 MB、
Untagged 59 MB、Malloc Small 15 MB。新版把 pane 的 `backdrop-filter` 去掉后，`owned unmapped (graphics)`
区域直接消失（vmmap 中该 region 类型不再出现）。

## 关键发现

1. **整屏 `backdrop-filter` 是最大的一块常驻图形内存。** 侧边栏/列表/阅读器三个 pane 各有一条
   `backdrop-filter: blur(52px) saturate(190%)`。Tauri 窗口本身开了
   `windowEffects: liquidGlassRegular + underWindowBackground`，`NSGlassEffectView` 已经在窗口后面模糊过背景，
   pane 再 blur 一遍「已经模糊过的背景」，视觉差异只有约 4% 的色偏（逐像素最大差 11/255，无布局/文字差异），
   却要分配 86 MB 的离屏 surface。删除后 vmmap 里该图形区完全消失，可见状态省 24 MB，
   隐藏状态省 31 MB（surface 在隐藏/重载后仍然驻留）。
2. **WebView 不会自己把长会话的内存还回来。** 12 小时会话后 WebContent 有 274.8 MB，而重载后同样页面的
   稳态是 89–106 MB。WebKit 在窗口隐藏后只是停止渲染，并不会释放 DOM/解码图片/layer backing。
3. **sidecar 的缓存和 IMAP 连接在窗口关闭后一直留着。** 图片 24 MB + favicon 4 MB 的上限会全部占满，
  翻译内存缓存 3 MB，4 个账号的 IMAP 连接（TLS 缓冲/IDLE）约 4–10 MB。
4. **`openAndSavePanelService` 一旦被叫起会长期驻留**（本机 39 MB）。它由 macOS 托管，
   App 只能避免不必要的文件面板调用，不能主动回收。
5. **“窗口开着”不等于“正在使用”。** 2026-12-29 排查一个连续运行 6 天的实例：整组进程约 687 MB，
   其中 WebContent 501 MB（峰值 744 MB）。当时 Bun Mail 并不是前台应用，但旧判定只看
   `is_visible && !is_minimized`，`/api/health` 仍返回 `visible: true`，导致隐藏回收从未触发。
   现在只有在 App 前台、窗口可见且未最小化、且 `NSWindow.occlusionState` 表明窗口未被完全遮挡时，
   才算“正在使用”。

## 已做的优化

### 1. 不在使用后的缓存回收（sidecar，`src/idle.ts` + `src/main.ts`）

- 渲染进程在“是否正在使用”变化时 `POST /api/app-state {visible}`（`keepalive: true`，失活瞬间也能送达；
  字段名沿用 `visible`，语义是“正在使用”）；Tauri 壳另有原生侧轮询，页面被 WebKit 挂起时也能在恢复后补报。
- **不在使用 10 分钟**（`BUN_MAIL_HIDDEN_CACHE_TRIM_MS`）：清空远程图片缓存、favicon 缓存、翻译内存缓存，
  `PRAGMA shrink_memory` 释放 SQLite 页缓存，再 `Bun.gc(true)` 把堆还给系统。实测 sidecar
  55.9 MB → 30 MB。
- **IMAP 连接不再按后台时长断开**：这条档位已经删掉。连接就是后台收信的那条线，窗口关着时新邮件要靠
  它送进来；关掉连接省下的只有几 MB，却会让整个后台停摆，所以不再用内存换收信。
- 不在使用期间不做重复清扫；每个后台周期只清一次。
- **唤醒后重连**：Mac 睡眠时进程里的计时器全部冻结，睡眠中的 socket 通常也已经死了。清扫循环发现
  两次清扫之间的时间差远超间隔（`looksLikeSleep`，门槛 120 秒），就认为机器睡过，把所有 IMAP
  连接重建一遍——睡醒后不用等 socket 超时，积压的邮件立刻补齐。

### 2. 不在使用后重载 WebView（Tauri 壳，`src-tauri/src/lib.rs` + `src-tauri/src/window_state.m`）

- 后台线程每 30 秒向原生桥询问窗口状态：App 是否在前台（`NSApplication.isActive`）、窗口是否可见、
  是否最小化、是否被完全遮挡（`NSWindow.occlusionState`）。四者都满足才算“正在使用”。
  **不在使用满 20 分钟**（`BUN_MAIL_IDLE_RELOAD_MS`）时执行一次 `webview.reload()`；每个后台周期只重载一次，
  回到使用状态后重置。
- 前端监听窗口 `focus` / `blur`、`document.visibilitychange` 等事件立即向壳查询原生状态，另有 5 秒轮询兜底
  （处理被遮挡但不改变键盘焦点的情况）；重载后启动阶段 4 秒轮询，直到窗口真正被使用。
  重载后的页面会收到「不在使用」的状态，**不请求、不轮询、不渲染数据**，只保留空壳；回来时才拉数据。
- 回到使用状态时前端立即刷新账号、邮箱、会话列表和当前会话；后台期间 15 秒账号轮询也会暂停。
- 前端把选择（账号/文件夹/红旗/统一收件箱）、打开会话 id、三个 pane 的滚动位置存进 `sessionStorage`
  （`web/src/lib/session.ts`），重载后原样恢复；`sessionStorage` 不跨 App 重启，所以冷启动仍是默认收件箱。
- **防丢数据**：前端在有写信窗口/任一弹窗/正在打开的草稿/打开的图片灯箱时通过 `set_reload_guard`
  告诉 Rust，此时不做重载（草稿保存是手动的，重载会丢未保存内容）。多个来源各自持锁，只有全部释放才允许重载。
- 实测（旧版隐藏回收）：隐藏 10 秒后日志出现 `[idle] reloaded the hidden webview ...`，进程号不变但内存回到
  刚启动水平；恢复窗口后收件箱、打开的会话、列表/阅读器滚动位置都回到原处。现在日志改为
  `[idle] reloaded the background webview ...`，同一个机制也覆盖切到后台和被遮挡的窗口。
- 端到端验证（缩短重载阈值）：切到别的 App 后 0.5 秒内 sidecar 收到后台状态，后台重载后再切回
  0.5 秒内恢复 `inUse` 并刷新数据；停留在前台时不会误重载。

### 3. 去掉 pane 的整屏 `backdrop-filter`（`web/src/styles.css`）

- 三块 pane 的 `backdrop-filter` 删除，保留原来的半透明底色；玻璃质感由原生 `NSGlassEffectView` 提供。
- 实测 WebContent 可见状态 106 MB → 82 MB，隐藏状态 120 MB → 89 MB；截图逐像素对比最大差 11/255，
  只体现在玻璃材质的轻微色偏，文字与布局完全一致。
- modal / composer / 右键菜单内部的 `backdrop-filter` 保留（打开时才分配，属于设计的一部分）。

### 4.（沿用上一轮）缓存字节预算与正文单次解析

- 远程图片缓存 24 MB 字节预算（单张 >2 MB 不缓存）、favicon 4 MB 预算、翻译内存 400 条 / 单条 ≤8 KB。
- 正文渲染从「sanitize + DOMParser 两遍」改为一次 `RETURN_DOM_FRAGMENT` 改写；正文 prepared 缓存 12 条。
- 同 URL 图片请求 single-flight，避免一封营销邮件里同一个 logo 并发解码多次。

## 观测与调参

- `/api/health` 的 `idle` 字段：`visible`、`hiddenForMs`、`idleForMs`、`cacheBytes` 以及缓存回收的
  阈值。`visible` 现在表示 App 正在使用（前台且窗口未被遮挡），不是“窗口存在”；
  排查时可以 `curl` 直接看回收有没有发生。
- 环境变量（都按毫秒、`0` 表示禁用该档）：
  - `BUN_MAIL_HIDDEN_CACHE_TRIM_MS`（默认 600000，10 分钟）
  - `BUN_MAIL_IDLE_SWEEP_MS`（默认 30000，清扫间隔）
  - `BUN_MAIL_IDLE_RELOAD_MS`（默认 1200000，20 分钟；0 关闭重载）
  - `BUN_MAIL_IDLE_CHECK_MS`（默认 30000，壳检查窗口状态的间隔）
- 单元测试：`tests/memory-idle.test.ts`（回收策略与睡眠判定）、`tests/session.test.ts`（快照解析/恢复边界）。

## 未做（收益或风险需要产品决策）

- **关闭窗口后直接退出 App**：能从中回收全部 WebKit 进程（约 400 MB），但会失去后台收信；
  更适合做成设置项（例如「关闭窗口后：保持后台运行 / 30 分钟后退出」）。
- **销毁并重建 WebView**（Tauri `WebviewWindowBuilder::from_config`）：可把 WebContent/GPU 进程整个结束，
  后台时再省约 110 MB，但窗口重建涉及透明标题栏/vibrancy 配置与失败兜底，风险高于当前 reload 方案。
- **图片代理降采样**（用 `sips` 把大图缩到 1600px 再返回）：能显著降低大段落图片的解码峰值
  （页面峰值仍在 199 MB 量级），但增加 CPU/延迟、改变交付内容。
- **列表虚拟化 / `content-visibility`**：当前一页 50 行，收益 3–5 MB，且有滚动条高度风险。
- **保留更多 `backdrop-filter`**：composer/settings 的面板背景本就 ≥96% 不透明，其 blur 视觉上不可见的，
  单个面板可再省几 MB；但只在打开时才有收益，暂不动。
