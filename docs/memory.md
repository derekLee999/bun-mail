# 运行时内存分析

测量方式：`footprint <pid>` 取 `phys_footprint`（即活动监视器「内存」列的口径，只算 dirty/compressed，不含共享库映射），配合 `vmmap -summary` 看分区。环境为 macOS 27.2.1 / Apple Silicon。

## 进程构成

Bun Mail 由三个进程组成（另有 WebKit 的 GPU / Networking XPC 进程由系统托管）：

| 进程 | 稳态 footprint | 说明 |
|---|---|---|
| Tauri 壳（`bun-mail`，Rust） | ~31 MB | WKWebView 宿主 + 原生窗口/菜单 + 系统框架 |
| Bun sidecar（`bun-mail-server`） | 23 MB（无账号连接）/ **31–33 MB**（3 个账号在线） | Bun 运行时底 ~5 MB + SQLite + IMAP 连接（约 3 MB/账号） |
| WebKit WebContent | **82–113 MB** | 页面 DOM / JS / 图形缓冲，随阅读活动波动 |
| WebKit GPU（系统进程，本 App 约） | ~23 MB | 合成、模糊、视频解码等 |

整体稳态 **约 160–180 MB**；关闭窗口不退出进程，但静置 3 分钟 footprint 稳定在 ±2 MB（无泄漏）。

## WebContent 内的分布（vmmap 摘要，空闲时 87.7 MB footprint）

| 区域 | dirty |
|---|---|
| `owned unmapped (graphics)` | ~40 MB |
| WebKit Malloc（DOM/JS/布局） | ~33 MB |
| Malloc Small（C++ 对象/字符串） | ~14 MB |
| 其余共享框架/代码 | 多为 resident 但非 dirty |

图形区主要来自带 `backdrop-filter` 的玻璃材质图层与文字/图像纹理；WebKit Malloc 主要是页面 DOM（列表 50 行、阅读器正文、图标）与 JS 堆。

## 已做的优化

### sidecar

- **远程图片缓存**：原来「最多 60 条、单条最多 4 MB」的上限，最坏可涨到 ~240 MB；改为 **24 MB 字节预算的 LRU**，超过 2 MB 的图片不进缓存（直接透传），命中时刷新 LRU 顺序。
- **发件人 favicon 缓存**：原来 200 条 × 单条最多 4 MB（最坏 ~800 MB）；改为单张 ≤256 KB、**4 MB 总预算的 LRU**，负缓存也计入预算。
- **翻译内存缓存**：1200 条且不限单条大小 → **400 条、单条 ≤8 KB**；SQLite 仍是持久缓存，行为不变。
- **同 URL 请求合并**：一封营销邮件常引用同一张 logo 十几次，现在并发请求只抓取/解码一次（`singleFlight`），减少瞬时缓冲与解码峰值。
- 懒加载未做：sidecar 空载底 ≈5 MB，已接近 Bun 运行时下限，进一步收益只有 1–2 MB。

### 前端

- **正文渲染从两遍 DOM 改为一遍**：原来是 `DOMPurify.sanitize`（解析+序列化）→ `DOMParser`（再解析）→ 再序列化；现在直接用 `RETURN_DOM_FRAGMENT` 在已 sanitize 的 DOM 上改写图片/链接，只解析一次、序列化一次。大邮件打开时的瞬时 DOM 峰值约减半。
- **正文渲染结果小缓存**（12 条 LRU）：来回切换会话、开关图片/翻译时不重复 sanitize 同一封正文。
- **译文缓存加上字节预算**：翻译后的 HTML（8 MB）与文本（1 MB），避免大正文的译文把内存顶满。
- 已确认没有别的无界累加：`bodies` 按会话重置、SSE 单连接、列表分页一次性数组。

## 未做（会影响体验或收益不足）

- **图片代理降采样**（用 `sips` 把大图缩到 1600px 再返回）：能把查看图片时的解码内存降数倍，但增加 CPU/延迟并改变交付内容，属于产品决策，未默认启用。
- **后台关闭 IMAP 连接**：可省 8–10 MB，但会破坏实时收信（IDLE），不值得。
- **虚拟化列表 / `content-visibility`**：当前一页 50 行，收益 3–5 MB，且有滚动条高度风险。
