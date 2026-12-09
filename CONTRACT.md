# agent-rules 契约（Host / Client 双方共同遵守）

本文件是 `dsh-agent-rules` 插件 Host 半与 Client 半之间的唯一接口约定。
两边各自实现，不得改动本契约；如需扩展，先改本文件并通知对方。

## 1. 产品目标

用户维护一份**统一规则库**；规则约束对象是**所有 DSH 原生智能体**（主智能体、子智能体、
工作流/团队里的 agent）。每个智能体在开始工作前能看到规则索引，并能通过
`agent_rules` 工具查询规则全文。

> 「所有智能体」的边界：由外部 CLI 托管的子智能体（`subagent_codex` /
> `subagent_claude_code` 拉起的独立进程）不消费 DSH 的系统提示与工具注册表，因此
> 规则不会自动进入它们；派发任务时需显式转述相关规则。

- 维护入口：DSH 设置 →「智能体规则」页（Client 半，`settings.section` 槽位）。
- 消费入口：所有智能体的系统提示里有一段全局规则索引（Host 半）+
  全局工具 `agent_rules`（Host 半）。
- 数据持久化：Host 半写 `<profile 目录>/agent-rules/rules.json`，Client 半不直接碰文件。

## 2. 规则数据模型

```jsonc
{
  "id": "rule-lx3k9a-7f2q",        // 服务端生成，[a-z0-9-]{1,64}，客户端新建时不要传
  "title": "先读文件再改文件",       // 必填，1..120 字符
  "content": "修改任何文件前……",     // 必填，1..8000 字符（纯文本，可含换行）
  "category": "general",            // 可选，默认 "general"，1..40 字符
  "severity": "must",               // 必填，枚举 must | should | may
  "enabled": true,                  // 必填，布尔
  "createdAt": 1762200000000,       // 服务端写入的 epoch 毫秒
  "updatedAt": 1762200000000        // 服务端写入的 epoch 毫秒
}
```

规则库文档（Host 内部）：`{ schemaVersion: 1, updatedAt: number, rules: Rule[] }`。
数组顺序就是显示顺序；`move` 接口改的就是数组顺序。

硬限制：规则总数 ≤ 200；`title` ≤ 120；`content` ≤ 8000；`category` ≤ 40。
`category` 只禁止控制字符（中文、斜杠、emoji 等允许）；`enabled` 必须是布尔值；
新建时传非字符串或空 `id` 会被拒绝（`VALIDATION`）。

## 3. Host HTTP API

- 前缀：`/agent-rules`，API 前缀：`/agent-rules/api`（同源，Client 用相对路径
  `fetch`，**不要**走 `connection.rpc`，**不要**依赖任何未声明的客户端服务）。
- 只允许 `GET`（读）与 `POST`（写）。
- 所有写请求必须带请求头 `x-agent-rules: 1`（CSRF 防护），并带
  `content-type: application/json`；缺失 → `403 {ok:false,code:'WRITE_PROTECTED'}`。
- 请求体上限 256 KiB；非法 JSON → `400 {ok:false,code:'VALIDATION'}`。
- 成功响应统一：`200 { "ok": true, "data": <payload> }`。
- 失败响应统一：`<4xx/5xx> { "ok": false, "code": string, "error": string }`。
  code 取值：`VALIDATION`(400) | `NOT_FOUND`(404) | `LIMIT`(409) | `CONFLICT`(409)
  | `WRITE_PROTECTED`(403) | `INTERNAL`(500)。

### 3.1 端点

| 方法 | 路径 | Body | data 载荷 |
| --- | --- | --- | --- |
| GET | `/agent-rules/api/state` | – | `State` |
| POST | `/agent-rules/api/save` | `{ id?, title, content, category?, severity, enabled? }` | `State & { ruleId }` |
| POST | `/agent-rules/api/delete` | `{ id }` | `State` |
| POST | `/agent-rules/api/set-enabled` | `{ id, enabled: boolean }` | `State` |
| POST | `/agent-rules/api/move` | `{ id, direction: "up" \| "down" }` | `State` |
| POST | `/agent-rules/api/seed` | `{}` | `State & { added: number, skipped: number }`（幂等：按 title 去重，仅补示例） |
| GET | `/agent-rules/api/preview` | – | `{ text: string, chars: number }` |

`State`：

```jsonc
{
  "rules": [ /* Rule[]，数组顺序即展示顺序 */ ],
  "updatedAt": 1762200000000,
  "count": { "total": 3, "enabled": 2 },
  "dataFile": "C:\\Users\\...\\.dsh\\profiles\\desktop\\agent-rules\\rules.json",
  "limits": { "maxRules": 200, "titleMax": 120, "contentMax": 8000, "categoryMax": 40 }
}
```

`preview.text` 是 Host 实际注入系统提示的那段索引文本（给用户看，用来确认
"智能体看到什么"）。Client 只负责展示，不改写。

### 3.2 行为错误（HTTP 状态之外的语义）

- `save` 传了不存在的 `id` → `404 NOT_FOUND`。
- 新建时已达 200 条 → `409 LIMIT`。
- 字段校验失败 → `400 VALIDATION`，`error` 是可直接展示的中文句子。

## 4. Host 工具契约（所有智能体可见）

工具名：`agent_rules`。只读，不允许通过工具写规则（写规则是用户行为）。

参数（JSON Schema，`additionalProperties: false`）：

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `action` | `"list" \| "get" \| "search"` | 默认 `list` |
| `id` | string | `action:"get"` 时必填 |
| `query` | string | `action:"search"` 时必填，大小写不敏感匹配标题/正文/分类 |
| `category` | string | 可选，按分类过滤 |
| `includeDisabled` | boolean | 默认 `false`；为 `true` 时包含已停用规则 |

`list`：返回所有启用规则的**全文**，按数组顺序；总字符预算 12000，超出时截断并在
结果末尾明确标注"已截断，请用 search/get 定位剩余规则"。
`get`：单条全文（含停用规则），不存在时返回明确的 not-found 文本。
`search`：返回命中规则的标题 + 命中片段（每条 ≤ 600 字符），最多 20 条。

工具结果给模型看的文本用中文 Markdown：

- `list`：首行 `# 智能体统一规则（共 N 条）`，随后一句使用说明；每条规则是
  `### <序号>. 【必须|应该|建议】<标题>` + 一行 `id: rule-xxx，分类: general，状态: 启用，更新于 <ISO>` + 空行 + 正文。
- `get`：`# 【级别】<标题>` + 同一行元信息 + 空行 + 正文。
- `search`：首行 `# 规则检索：<query>（命中 N 条）`；每条 `### 【级别】<标题>  (id: rule-xxx，分类: …，启用)` + `> 片段`。

空库时 `list` 明确说明"规则库为空"；`get`/`search` 没有命中时给出可直接执行的下一步提示。

## 5. 系统提示注入契约

- 全局 section，名称 `agent-rules:global`，`order: 100`（紧跟 persona 之后）。
- 内容是**索引**（不是全文）：标题 `## 统一规则索引（所有智能体适用）` + 一段说明 +
  每条一行 `- 【必须】标题 — 摘要（正文首行，≤80 字符）`，最多 40 条，超出标注还有 N 条。
- 索引里固定包含一句：`这里只是索引（共 N 条启用规则），完整内容请调用 agent_rules 工具（action: "list"）。`
  末尾固定一句：`开始任何任务前先读取并遵守这些规则；规则变化后以最新内容为准。`
- 空库时输出 `## 统一规则索引（所有智能体适用）` + `当前没有启用中的规则。`，不输出列表。
- 规则变化后，下一轮 step 重新装配时自动生效（section 的 text 是函数，每次装配求值）。

## 6. Client 半约定

- 文件：`client.js`（纯 JS，无构建步骤），模块 id 必须等于包名 `dsh-agent-rules`。
- 包装格式与 `../requirement-copilot/client.js` 完全一致：

```js
window.__ModuleLoader__.load({
  id: 'dsh-agent-rules',
  factory(require) {
    'use strict'
    const React = require('react')
    const h = React.createElement
    // ...
    return { inject, apply }
  },
})
```

- 只 `require('react')`；禁止 require 任何 `@deepseek-ai/*`（含
  `dsh-client-ui-primitives`）、禁止 CDN、禁止 `dangerouslySetInnerHTML`。
- 导出：`inject = ['slots', 'locale']`；`apply(ctx)`。
- 注册前先 `ctx.effect(() => ctx.locale.register(NS, { zh, en }), '...')`，
  `const t = ctx.locale.bind(NS)`；`NS = 'agent-rules'`。
- 槽位注册（唯一必需槽位）：

```js
ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
  name: 'settings.section',
  id: 'agent-rules',        // 设置页导航 key
  order: 30,
  label: () => t('nav.label'),
  locale: NS,
}, AgentRulesSection)))
```

  组件从 factory 闭包读取注入的 `t` / store，不需要 `inject` 注册选项。
- 数据通道：`fetch` 相对路径，见 §3。GET 不带头；POST 带
  `{'content-type':'application/json','x-agent-rules':'1'}`。
- 视觉：只使用 `--dsw-alias-*` 主题 token（清单见 §7）；class 前缀 `ar-`；
  样式用组件内 `<style>` 元素注入，随卸载移除。禁止写 `document.body`、
  禁止改宿主 DOM。
- 可见文本全部走 `t('...')`，zh/en 两套字典 key 必须完全一致。
- 交互完整性：加载中、加载失败（可重试）、保存失败（展示服务端 `error`）、
  空库、删除二次确认、`role="switch"` + `aria-checked`、按钮有可访问名称、
  Enter/Escape 不劫持（编辑是页内表单，不用模态）。

### 6.1 UI 信息架构（必须实现）

1. 页头：标题「智能体规则」+ 说明「这些规则注入到所有 DSH 内建智能体（含子智能体）的
   系统提示索引，并可被 `agent_rules` 工具查询」+ 统计「共 N 条 · 启用 M 条」。
2. 工具栏：「新建规则」「刷新」「添加示例规则」（空库时突出）。
3. 规则列表（按顺序）：严重级别徽章（必须/应该/建议）、标题、分类、启用开关、
   上移/下移、编辑、删除（二次确认）。停用规则降低视觉权重但不隐藏。
4. 内联编辑器（新建/编辑共用，出现在列表上方）：
   - 标题（input，必填）、分类（input + datalist 建议 general/security/coding/communication/files）、
     严重级别（select：必须/应该/建议）、正文（textarea，必填，等宽字体）、
     启用（switch，默认开）。
   - 「保存」「取消」；前端先做必填与长度校验，失败不发请求。
5. 折叠面板「智能体看到的索引」：点开时 GET preview，`white-space: pre-wrap`
   展示文本 + 字数；加载失败就地显示错误。
6. 所有异步操作有 busy 状态，防止重复提交。

## 7. 主题 token（只准用这些）

`--dsw-alias-bg-base` `--dsw-alias-bg-layer-1` `--dsw-alias-bg-layer-2`
`--dsw-alias-bg-overlay` `--dsw-alias-border-l1` `--dsw-alias-border-l2`
`--dsw-alias-brand-primary` `--dsw-alias-label-primary` `--dsw-alias-label-secondary`
`--dsw-alias-state-error-primary` `--dsw-alias-state-idle-primary`
`--dsw-alias-state-success-primary` `--dsw-alias-state-warn-primary`
`--dsw-specific-sidebar-fill`

## 8. 文件归属（写入范围，互不越界）

| 文件 | 归属 |
| --- | --- |
| `index.js` `lib/**` `package.json` `cordis.patch.yml` `README.md` `CONTRACT.md` `tests/**` | Lead |
| `client.js` `locale/**` `icon.svg` | ui-builder |
| `docs/REVIEW.md` `docs/VERIFY.md` `tools/**` | verifier |

## 9. 验收

- `node --check` 通过所有 JS 文件；`node --test tests/` 通过。
- 安装后：`agent_rules` 出现在工具列表；设置页出现「智能体规则」；GET
  `/agent-rules/api/state` 返回 200；写完规则后 preview 文本变化；系统提示索引
  包含新规则（由 Host 单测 + live 检查覆盖）。
- 不改动其他插件的文件与数据。
