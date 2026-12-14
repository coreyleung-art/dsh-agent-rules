# dsh-agent-rules 验证记录（VERIFY.md）v2 — 复审后修复

- 复审时间：2026-11-03 15:15–15:30（Asia/Shanghai），Windows
- 工作区：`C:\Users\YOUR_USERNAME\Documents\deepseek-harness\default-workspace`
- GUI：`http://127.0.0.1:51053`；profile：`desktop`
- Node：`C:\Users\YOUR_USERNAME\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe` → `v24.21.0`
- 约束：未写 live API、未调用 `/seed`、未 reload、未安装/卸载插件；只更新 `docs/REVIEW.md` 与本文

## 1. 复审命令与结果

| # | 命令 | 类型 | 结果 |
| --- | --- | --- | --- |
| 1 | 7 个源 JS + 2 个测试 JS 逐个 `node --check` | static | **9/9 PASS**（client/index/lib×5/tests×2） |
| 2 | `node agent-rules/tests/host.test.mjs` | static | **29 tests，29 pass，0 fail**，≈306 ms；新增用例：loadStats、seed-at-limit、charset、invalid JSON、delete/move 404、HTTP 非布尔 set-enabled、控制字符清理、数据目录重建、持久化失败不泄漏 |
| 3 | `GET /agent-rules/api/state` | **live 只读** | 200；`rules:[]`、`count:{total:0,enabled:0}`、`dataFile=C:\Users\YOUR_USERNAME\.dsh\profiles\desktop\agent-rules\rules.json`、`limits:{200,120,8000,40}` |
| 4 | `GET /agent-rules/api/preview` | **live 只读** | 200；`{"text":"## 统一规则索引（所有智能体适用）\n\n当前没有启用中的规则。","chars":31}` |
| 5 | `Test-Path C:\Users\YOUR_USERNAME\.dsh\profiles\desktop\agent-rules` | live 文件系统 | True（目录存在）；`rules.json` = False（库为空，符合 Lead 清理说明） |
| 6 | `netstat -ano \| 51053` | live 只读 | `TCP 127.0.0.1:51053 LISTENING` —— 仅 loopback，验证 README:98 的绑定说明 |
| 7 | `cordis_inspect_query(host, Tool, listTools)` | **live host** | 工具表含 `agent_rules`：`action` enum、`id`、`query`、`category`、`includeDisabled`，`additionalProperties:false`（与 CONTRACT §4 一致） |
| 8 | `cordis_inspect_query(client, Slots, listSubTree, {root:'settings.section'})` | live client | **超时**：`timed out after 10000ms`（累计 5 次，含 Theme.listTokens）→ occupant/视觉未独立确认 |
| 9 | 首轮发现回读（源码行号） | static | 见 §2。Lead 最终告知：live smoke 8/8、N1 live 400；本次只复跑 Host 测试，未 POST |
| 10 | 复审后代码抽查 | static | `http.js:130-134` 原样传 enabled；`rules.js:73-75` 扩展字符类；`README.md:107-108,48`、`CONTRACT.md:175` 已更新；`tests/host.test.mjs:468-471` 覆盖非布尔 enabled |

## 2. 修复点逐项核验（当前源码）

### Host
- F1 自愈：`store.js:106-117` `ensure()` 在 `ensured` 时仍 `existsSync(dataDir)`，缺失则重建；`store.js:191-232` `persist()` 遇 ENOENT 重置 ensured、重建后重试一次；`store.js:241-259` 失败清缓存。
- F2 content-type：`http.js:187-191` 取 `content-type` 第一段、小写、去空格，必须 `application/json`，否则 403 `WRITE_PROTECTED`；`http.js:23,71-74` 仍为 256 KiB；`http.js:89-93` 非法 JSON → 400 VALIDATION。
- F4：`store.js:241-256` catch 内 `this.cache = null`；测试“failed persist never leaks…”
- F5a/b：`store.js:270-272`（id 非字符串/空 → VALIDATION）；`rules.js:115-121`（save enabled 非布尔 → VALIDATION）；`store.js:302-305`（setEnabled 非布尔 → VALIDATION）。
- **N1（RESOLVED）**：`http.js:130-134` 已原样传 `payload.enabled`；`store.setEnabled` 非布尔 → VALIDATION；HTTP 回归用例 `tests/host.test.mjs:468-471`；Lead live 复核 `{enabled:"true"}` → **400**（外部证据，我未 POST）。
- **N2/N3（RESOLVED）**：`README.md:107` 已为“29 项”、`README.md:108` 补 live-smoke 8 项；`README.md:48` 空库措辞改为“索引标题 + 当前没有启用中的规则”；`CONTRACT.md:175` 页头改为“DSH 内建智能体”。
- **N4（RESOLVED）**：`rules.js:73-75` 现移除 U+00AD、U+200B–200F、U+FEFF、U+2060–2064、U+2066–206F（以及 C0/C1）；`rules.js:98` CRLF 归一；`tests/host.test.mjs:124` 覆盖 `\u200b`/`\ufeff`。
- **N5（STILL OPEN，非阻塞）**：>256 KiB 请求体测试仍缺失（`http.js:23,71-74`；大流量 streaming 用例在本沙箱不稳定）；`node --test tests/` 仍 `spawn EPERM`。HTTP 非布尔 set-enabled 测试已补齐。
- F5d/e：`rules.js:104-108` category 自由文本；`rules.js:192-218` `loadStats {invalid, overflow}` 非枚举；`store.js:157-163` 分别记录 invalid/overflow。
- F6：`http.js:138-141` seed 返回 `added/skipped`，`CONTRACT.md:65` 已同步。

### Client
- F3：`client.js:730-751` 以 `loaded` 标记在 `finally end()` 之后调用 `refreshPreview()`；`client.js:754-772` 的 `begin('preview')` 不再被 load 占位拦截。
- F6：`client.js:922-927` 从 `result.data.added` 区分 `notice.seeded` / `notice.seedNoop`；`client.js:1002-1003` seed 按钮 `disabled: anyBusy || !dataReady || atLimit`。
- 文案：`client.js:43`（zh）与 `client.js:122`（en）已改为“所有 DSH 内建智能体 / built-in DSH agent”；`notice.seedNoop` 中英各一（`client.js:60,139`）。
- locale：脚本统计 `ZH=67`、`EN=67`，键集合完全一致，`notice.seedNoop` 两侧均存在。
- 其余静态项不变：仅 `require('react')`；无 `dangerouslySetInnerHTML/innerHTML/document.*`；仅 11 个允许的 `--dsw-alias-*`；全部 `ar-` class；hooks 顶层；列表 key；`aliveRef/busyRef` 防护。

### 文档
- 已对齐：`CONTRACT.md:12-14`（外部 CLI 例外）、`40-41`（category/enabled/id）、`48-49`（content-type）、`65`（seed 字段）、`110-124`（工具格式/§5 结尾/空库）、`README.md:34-36`（安装/restart）、`96-99`（loopback + content-type 安全说明）。
- **N2/N3/N4 已 RESOLVED**：`README.md:107-108`（29 项 + live smoke 8 项）、`README.md:48`（空库含索引标题）、`CONTRACT.md:175`（DSH 内建智能体）已同步；`rules.js:73-75` 已扩展不可见字符类。
- **N5（STILL OPEN，非阻塞）**：>256 KiB 请求体测试仍缺失（大流量 streaming 在本沙箱不稳定）；`node --test agent-rules/tests/` 仍 `spawn EPERM`（非插件失败）。

## 3. live / static / 未验证

| 类别 | 项目 |
| --- | --- |
| **live 已验证** | `/state`、`/preview` 200 且载荷符合契约（#3/#4）；数据目录存在且库为空（#5）；监听地址 `127.0.0.1`（#6）；`agent_rules` 在 live 工具表（#7） |
| **static 已验证** | #1/#2 全部；修复点源码核验（§2）；locale 67/67；文档比对（§2 文档） |
| **未验证** | Client `settings.section` occupant/order/视觉（#8 超时；Lead 称 active）；live 写入与写后 preview/系统提示变化（未 POST；Lead live smoke 8/8 为外部证据）；`agent_rules` 实际调用（本会话工具清单未暴露）；外部 CLI/workflow/Agent Teams 覆盖 |
| **保持干净** | 本次未 POST、未 `/seed`、未 reload；profile 数据目录未写；仅改 `docs/REVIEW.md`、`docs/VERIFY.md` |

## 4. 结论

修复验证通过：F1–F8 的实质问题均已解决，N1–N4 已修复；唯一保留 N5（>256 KiB body 用例缺席、`node --test` 沙箱限制）。最终判定见 REVIEW.md：**PASS WITH 1 ISSUE**。
