# dsh-agent-rules 独立复核报告（REVIEW.md）v2 — 复审后修复

- 复核对象：`dsh-agent-rules` v1.0.0（工作区 `agent-rules/`，profile `desktop`，`link:` 安装）
- 复核人：verifier
- 复审时间：2026-11-03 15:15–15:30（Asia/Shanghai）
- 方法：重读当前源码 + `node --check` + Host 单测 + live 只读 HTTP + Host `cordis_inspect` + 文档/契约比对
- 边界：未写 live API、未调用 `/seed`、未 reload、未安装/卸载插件；只更新 `docs/REVIEW.md` 与 `docs/VERIFY.md`
- **最终结论：PASS WITH 1 ISSUE** —— 首轮 F1–F8 实质 RESOLVED，N1–N4 已修复；仅 N5（>256 KiB body 测试缺失 / `node --test` 沙箱限制）保留，不阻塞交付

## 0. 首轮发现复审状态

| 首轮发现 | 状态 | 依据（当前文件:行） |
| --- | --- | --- |
| F1 数据目录被删后不重建 / 写入 500 | **RESOLVED** | `lib/store.js:106-117`（`ensure()` 每次 `existsSync` 复核，失败重置）；`store.js:191-232`（`persist()` 遇 ENOENT 重建后重试一次）；`store.js:241-259`（持久化失败清缓存）；测试“store: recreates a removed data directory on the next write”通过 |
| F2 写请求未校验 content-type | **RESOLVED** | `lib/http.js:187-191`（`application/json`，允许 charset，否则 403 WRITE_PROTECTED）；测试“write without application/json content-type is rejected”与 charset 通过 |
| F3 刷新列表后预览不刷新 | **RESOLVED** | `client.js:730-751`：`loaded` 标记在 `finally end()` 之后才 `refreshPreview()`，不再被 `busyRef='load'` 拦截 |
| F4 持久化失败泄漏未落盘变更 | **RESOLVED** | `store.js:241-256`：mutate 的 try/catch 在失败时 `this.cache = null`；测试“store: failed persist never leaks an unpersisted mutation”通过 |
| F5a save 收到非字符串/空 id | **RESOLVED** | `store.js:270-272`（非空字符串，否则 VALIDATION）；测试覆盖 `id:123` / `'   '` |
| F5b 非布尔 enabled（store 层） | **RESOLVED** | `lib/rules.js:115-121`（save 校验）；`store.js:302-305`（setEnabled 校验） |
| F5b 非布尔 enabled（HTTP 层） | **RESOLVED** | `http.js:130-134` 已改为原样传 `payload.enabled`（注释明确禁止 coercion）；`store.setEnabled` 校验生效（`store.js:302-305`）；HTTP 回归用例在 `tests/host.test.mjs:468-471`；Lead live 复核 `enabled:"true"` → 400 |
| F5c 控制/bidi 字符清理 | **RESOLVED** | `rules.js:73-75` 现覆盖 U+0000–0008、000B–001F、007F–009F、00AD、200B–200F、202A–202E、2060–2064、2066–206F、FEFF；`rules.js:98` CRLF 归一；测试 `tests/host.test.mjs:124` |
| F5d category 字符集过严 | **RESOLVED** | `rules.js:104-108` 改为自由文本（仅控制字符与长度限制）；`CONTRACT.md:40` 已同步 |
| F5e >200 条日志措辞 | **RESOLVED** | `rules.js:192-218` `loadStats {invalid, overflow}`（非枚举）；`store.js:157-163` 分别记录 invalid 与 overflow |
| F6 seed 响应/提示/上限按钮 | **RESOLVED** | `CONTRACT.md:65` 更新为 `State & {added, skipped}`；`client.js:922-927` 按 `added` 区分 `notice.seeded/seedNoop`（zh/en 67/67）；`client.js:1002-1003` seed 按钮在 `atLimit` 时禁用 |
| F7 测试缺口 | **PARTIAL（仅 N5）** | Host 29/29 通过，含 loadStats、seed-at-limit、charset、invalid JSON、delete/move 404、HTTP 非布尔 set-enabled；仅 >256 KiB body 测试与 `node --test` 沙箱限制保留 |
| F8 README/CONTRACT 偏差 | **RESOLVED** | `README.md:107-108`（29 项 + live smoke 8 项）、`README.md:48`（空库含索引标题）、`CONTRACT.md:175`（DSH 内建智能体）均已同步；工具格式/§5/seed/外部 CLI/restart/安全说明此前已对齐 |
| F9 插件 API 未鉴权 | **STILL OPEN（接受风险）** | `README.md:98-99` 已注明默认 loopback 绑定与写接口要求；实测 `netstat` 仅监听 `127.0.0.1:51053`，风险限于本机，契约未要求额外鉴权 |
| F10 工具/Client 实时验证限制 | **PARTIAL** | Host `Tool.listTools` 已确认 `agent_rules`（参数/`additionalProperties:false` 不变）；Client `Slots.listSubTree(root=settings.section)` 本次仍 10000 ms 超时（累计 5 次），occupant/视觉仍未独立确认 |

## 1. 逐条契约判定（当前代码）

| 契约条款 | 判定 | 依据 |
| --- | --- | --- |
| §1 产品目标 / 外部 CLI 边界 | **PASS** | `index.js:43-58`；`CONTRACT.md:8-14` 已写明外部 CLI 例外；本复核子智能体系统提示含索引 |
| §2 数据模型/限制 | **PASS** | `rules.js:88-123,192-218`；`CONTRACT.md:40-41`（category 自由文本、enabled 布尔、id 校验） |
| §3 HTTP 方法/CSRF/同源/体积/JSON/content-type/信封 | **PASS** | `http.js:152-213`；content-type `http.js:187-191`；256 KiB `http.js:23,71-74`；非法 JSON `http.js:89-93`；状态映射 `http.js:25-32,210-211` |
| §3.1 端点/`State`/seed 扩展 | **PASS** | `http.js:120-143`；`CONTRACT.md:58-66`；live GET 200 且字段一致 |
| §3.2 行为错误 | **PASS** | `store.js:277,281-283,295,309,320-323`；`http.js:130-134,210-211`（set-enabled 非布尔 → 400 VALIDATION） |
| §4 工具契约 | **PASS** | `lib/tool.js:64-100`；`CONTRACT.md:108-115` 已按 `### <序号>. 【级别】标题` + meta 行更新；空库文案一致 |
| §5 系统提示注入 | **PASS** | `rules.js:233-258` 与 `CONTRACT.md:117-125` 一致：固定包含句、末尾句、空库标题+句、摘要 ≤80（`rules.js:208-216`） |
| §6 Client 半约定 | **PASS** | 模块/包装/`inject/apply`/locale/槽位/主题 token/`ar-`/React 文本渲染均符合；F3 已修 |
| §6.1 UI 信息架构 | **PASS** | 实现齐全（`client.js:967-1206`）；页头文案“DSH 内建智能体”与 `CONTRACT.md:175` 已一致（`client.js:43,122`） |
| §7 主题 token | **PASS** | 仍仅用 §7 清单内 11 个 token |
| §8 文件归属 | **PASS（本次）** | 本次只改 docs；client.js 由 Lead 修改（见任务说明），未越界 |
| §9 验收 | **PASS（受限）** | `node --check` 9/9；Host 29/29；live GET `/state`、`/preview` 200；`agent_rules` 在 live 工具表；Lead live smoke 8/8、N1 live 400（外部证据，我未 POST）；client 槽位仍未独立确认 |

## 2. 新问题状态

- **N1 — RESOLVED**：`http.js:130-134` 原样传 `payload.enabled`，`store.setEnabled` 非布尔 → VALIDATION；HTTP 回归用例 `tests/host.test.mjs:468-471`；Lead live 复核 `{enabled:"true"}` → 400。
- **N2 — RESOLVED**：`README.md:107` 已为“29 项”，并新增 `README.md:108` live-smoke 8 项说明。
- **N3 — RESOLVED**：`README.md:48` 已改为“只显示索引标题和「当前没有启用中的规则。」”；`CONTRACT.md:175` 已改为“所有 DSH 内建智能体”，与 `client.js:43,122` 一致。
- **N4 — RESOLVED**：`rules.js:73-75` 已覆盖 U+00AD、U+200B–200F、U+FEFF、U+2060–2064、U+2066–206F（另含 C0/C1）；测试 `tests/host.test.mjs:124` 覆盖 `\u200b`/`\ufeff`。
- **N5 — STILL OPEN（非阻塞）**：>256 KiB 请求体测试仍缺失（`http.js:23,71-74`；大流量 streaming 测试在本沙箱不稳定）；`node --test tests/` 仍受 `spawn EPERM` 环境限制。HTTP 非布尔 set-enabled 测试已补齐。

## 3. 未独立验证

- Client `settings.section` occupant 是否 active、order 30、视觉/明暗主题：`Slots.listSubTree` 5 次超时（页面未连接）；Lead 已告知 active，本报告不将其当作独立证据。
- live 写入/写后 preview/系统提示变化：按指令未 POST；Lead 的 live smoke 8/8 为外部证据。
- 本复核子智能体的工具清单仍未渲染 `agent_rules`，故未实际调用工具；仅 `Tool.listTools` 注册证据。
- 外部 CLI 子智能体、workflow/Agent Teams 的规则覆盖：仅代码/文档推断。

## 4. 最终判定

修复质量良好：F1–F8 的实质问题均已解决并有测试/文档同步；N1–N4 已修复（N1 另有 Lead live 400 佐证）。唯一保留项 N5 是测试环境/覆盖限制（>256 KiB body 用例缺席、`node --test` 沙箱阻塞），不影响功能与契约符合性。**PASS WITH 1 ISSUE**。
