# agent-rules — 智能体规则管理插件

统一规则库：**你在设置页维护规则，所有智能体在开始工作前都能看到规则索引，并可通过
`agent_rules` 工具查询规则全文。**

- 约束对象：**所有智能体**——当前会话的主智能体、子智能体（subagent）、工作流与团队
  里的 agent 都使用同一份全局规则。
- 维护入口：DSH 设置 →「智能体规则」。
- 消费入口：全局系统提示索引 + 全局工具 `agent_rules`（只读）。

## 它解决什么

同一个 profile 里常有多个会话、多个子智能体。把「先读后改」「不写密钥」「破坏性操作先
确认」这类要求写在某一次对话里，换个会话就丢了。本插件把这类要求变成一份**可维护、
可查询、全局生效**的规则库：

1. 系统提示里固定注入一段**规则索引**（标题 + 一句摘要），每个智能体每轮都能看到；
2. 智能体需要完整内容时调用 `agent_rules` 工具（`list` / `search` / `get`），拿到全文；
3. 规则变化后，下一轮模型请求自动使用新内容，无需重启 Harness。

规则是**行为约束**（提示词层面的规范），不是硬性权限控制；真正的权限仍由沙箱与审批策略
负责。

## 安装

开发目录即安装源（profile 通过 `link:` 引用工作区目录）：

```bash
# 在 Harness 里用插件管理器安装（推荐，走正常 profile 流程）
# plugin_manager action: install_bundle  target: <本目录绝对路径>
```

安装后本 bundle 的 `cordis.patch.yml` 会插入 Host 半，`package.json` 的 `dsh.client`
声明会把设置页注册到 Web UI。当前 profile 里安装/启用后通常无需重启即可生效（Host 半经
HMR 挂上，设置页槽位即刻注册）；若安装结果返回 `restart-required`，或你修改了 Host 代码
后想强制加载新模块，重启一次 DSH 即可完全生效。设置页未出现时先刷新页面一次。

## 使用

### 1. 维护规则

设置 →「智能体规则」：

- **新建规则**：标题、分类、严重级别（必须 / 应该 / 建议）、正文、是否启用。
- 列表里可启用/停用、上移/下移（顺序即注入顺序）、编辑、删除（二次确认）。
- 「添加示例规则」一键加入 7 条常用规则，按标题去重，不会覆盖你改过的内容。
- 「智能体看到的索引」展开后是**真实注入系统提示的文本**，用来确认智能体看到什么。
- 空库不会注入任何规则；系统提示只显示索引标题和「当前没有启用中的规则。」

### 2. 智能体侧

- 系统提示索引示例：

  ```markdown
  ## 统一规则索引（所有智能体适用）

  以下规则由用户维护，适用于所有智能体（含子智能体和被委托的 agent）。开始任何任务前必须先读取并遵守。
  这里只是索引（共 2 条启用规则），完整内容请调用 agent_rules 工具（action: "list"）。

  - 【必须】修改前先读，改完必验证 — 修改任何文件之前先完整读取目标文件…
  - 【应该】如实报告结果与限制 — 报告以实际证据为准…
  ```

- 工具 `agent_rules`：
  - `action: "list"`（默认）：返回启用规则全文，按顺序，总量超过 12000 字符时明确标注截断；
  - `action: "search"`：按关键词检索标题/正文/分类，返回片段（`includeDisabled` 可含停用规则）；
  - `action: "get"`：按 id 读取单条全文。
  - 工具只读——规则只能由用户在设置页修改，智能体无法自行增删改规则。

## 数据位置

每条 profile 一份：`<profile 目录>/agent-rules/rules.json`

- 默认：`~/.dsh/profiles/<profile>/agent-rules/rules.json`
- 写入是原子的：先写临时文件再 rename；上一版保留为 `rules.json.bak`。
- 文件损坏时 Settings 与工具都会明确报错并给出备份路径，不会静默清空数据。

## HTTP API（设置页使用，同源）

前缀 `/agent-rules/api`：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/state` | 规则列表 + 统计 + 数据文件路径 + 限制 |
| GET | `/preview` | 实际注入系统提示的索引文本 |
| POST | `/save` | 新建或更新一条规则 |
| POST | `/delete` | 删除规则 |
| POST | `/set-enabled` | 启用/停用 |
| POST | `/move` | 上移/下移 |
| POST | `/seed` | 幂等地加入内置示例 |

写请求必须带 `x-agent-rules: 1` 请求头；跨源请求被拒绝；响应统一
`{ ok: true, data }` / `{ ok: false, code, error }`。

## 安全模型

- 数据只在本机 profile，目录由 Host 从 `profileContext` 解析，不写入会话日志；
- HTTP 接口由 DSH web 服务器承载，默认只绑定 `127.0.0.1`；写接口额外要求自定义请求头
  （跨站无法在不触发预检的情况下发送）、`application/json` 内容类型与同源校验；
- 工具只读，模型不能通过工具改规则；
- 规则正文按纯文本处理：设置页用 React 文本渲染，系统提示与工具输出都是纯文本，不解析
  HTML/Markdown 注入。

## 开发

```bash
node tests/host.test.mjs   # Host 单测 + HTTP 集成测试（29 项）
node tests/live-smoke.mjs  # 已安装插件的 live HTTP 冒烟（8 项，需 GUI 在跑）
node --check index.js lib/*.js client.js
```

文件布局：

```text
agent-rules/
├─ index.js            Host 入口：注册工具、系统提示 section、HTTP API
├─ lib/rules.js        规则模型、校验、系统提示索引、工具输出渲染
├─ lib/store.js        持久化（原子写、备份、缓存）
├─ lib/http.js         同源 HTTP API（CSRF/同源/体积校验）
├─ lib/tool.js         agent_rules 工具定义
├─ lib/seed.js         内置示例规则
├─ client.js           设置页（settings.section，纯 JS，无构建）
├─ locale/             插件标题与描述（zh/en）
├─ icon.svg            插件图标
├─ tests/host.test.mjs Host 测试
├─ imports/            外部规则库改造与批量导入（JSON + 幂等脚本 + 映射报告）
├─ docs/               独立复核报告 + Lean 4 形式化门设计
└─ CONTRACT.md         Host / Client 接口契约
```

> **形式化门（规划）**：`docs/FORMAL-GATE-DESIGN.md` 描述了把「完成门 / 崩溃核对门 / 高风险门 / 重试预算门 / 爆炸半径门 / 密钥门」用 Lean 4 形式化（门逻辑本身可证明），运行时用判定表 + 官方 approval/sandbox 执行的分层设计。当前仅设计稿，未实现、未安装 Lean 工具链。

## 从外部规则库导入

`imports/` 保存一次真实的改造案例：把一份外部「AI 工程规则总纲」筛成通识规则并批量入库。

- [imports/REPORT.md](agent-rules/imports/REPORT.md)：逐条映射（哪些导入/合并/跳过及原因）、导入结果、后续调整建议；
- [imports/ai-engineering-general.rules.json](agent-rules/imports/ai-engineering-general.rules.json)：改写后的 13 条规则（标题/正文/分类/级别）；
- [imports/import.mjs](agent-rules/imports/import.mjs)：按标题去重的幂等导入脚本，直连插件同源 HTTP API。

```bash
node agent-rules/imports/import.mjs              # 默认导入上面的 JSON
node agent-rules/imports/import.mjs <file.json>  # 导入你自己的规则集
```

脚本只新增、不修改也不删除既有规则；重复运行安全（已存在标题会跳过）。导入后可在设置页继续微调或停用。

## 已知限制

- 规则是提示词层约束，不是强制拦截；需要硬性限制请使用沙箱与审批策略。
- 规则库按 profile 隔离（不同 profile 不共享），这是为了让每个 profile 的约束可独立管理。
- 「所有智能体」指 DSH 原生智能体（主智能体、`subagent`、workflow、Agent Teams 成员）：它们
  共享同一份系统提示与工具注册表。由外部 CLI 托管的子智能体（如 `subagent_codex` /
  `subagent_claude_code` 拉起的独立进程）不消费 DSH 的系统提示与工具，因此规则不会自动
  进入它们；需要时请在派给它们的任务里显式转述相关规则。
- 设置页视觉验证依赖真实浏览器；本仓库的自动化验证覆盖语法、契约、HTTP 集成、槽位注册与
  实际 HTTP 往返，像素级外观需在页面中确认。
