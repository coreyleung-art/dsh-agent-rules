# Lean 4 形式化门设计文档（工程门 / 结构门）

- 状态：设计稿（P0），未实现、未编译验证
- 日期：2026-11-03
- 适用范围：`dsh-agent-rules` 的 v3 演进方向；DSH `desktop` profile
- 约束：门逻辑用 **Lean 4 形式化**（用户选择 B）；执行底座**委托 DSH 官方机制**；本阶段只出设计、不改代码（用户选择 C）
- 关键前提：本机当前**未安装 Lean 工具链**（`lean` / `lake` / `elan` 均不存在），DSH 无内置 Lean；文中 Lean 片段是**示意，未编译**

---

## 0. 结论摘要

1. **能做，但要做对定位**：Lean 4 形式化的是"门逻辑/策略内核"的安全性（审批顺序、完成条件、重试预算、权限包含等），**不是**业务事实真相，也**不是**提示词类语义规则（不虚构、结论先行、如实报告无法形式化）。
2. **形式化 + 运行时必须分层**，否则会出现"证明的门"和"跑的门"两张皮：
   - **设计期（离线）**：Lean 4 证明策略内核满足安全不变式；CI 强制 `lake build` 且禁止 `sorry`；
   - **运行期**：Host 插件用**有限状态机 + 由 Lean 生成的判定表**做 O(1) 决策，审批/沙箱/读前写等执行动作**委托 DSH 官方 seam**；
   - **对账期（离线）**：用会话审计日志重放到 Lean 模型，检测"运行时实现偏离形式化模型"。
3. **只形式化 6 类门**（高风险、完成、崩溃核对、重试预算、爆炸半径、密钥），其余 14 条规则保持"软层/检查项"，不强行形式化。
4. **最大风险不是 Lean，而是输入可信度**：动作分类（shell 命令是否破坏性）、验证证据、审批者身份。设计上必须"未知即 ask/deny"、证据只采信宿主工具结果、审批者 ≠ 执行者。

---

## 1. 定义与边界

- **工程门**：任务推进/完成前必须满足的工程质量条件（完成需独立验证、失败需核对、重试有上限、影响范围有预算）。
- **结构门**：操作与交付必须满足的结构性条件（动作分类合法、工具权限包含、交付物结构合法、敏感信息不落盘）。
- **形式化门的含义**：把"什么状态、什么动作、允许/询问/拒绝"写成 Lean 4 的**全函数**，并用定理证明：任何被允许的轨迹都不会违反安全不变式。它证明"策略内核自洽"，不证明"门被正确执行"，后者靠运行时 + 对账 + 官方硬门。

**Lean 4 形式化不了的**：真实性（模型有没有编造）、语义质量（结论是否先行）、沟通风格、需求理解正确性。这些只能做软约束或抽样审查。

---

## 2. 与 DSH 官方机制的分工（不重造轮子）

| 关注点 | 官方机制（已存在） | 本设计中的角色 |
|---|---|---|
| 高风险审批 | `dsh-user-approval`（`ctx.approval`）、`dsh-permission-presets` | 形式化门只决定"何时必须 ask"；ask 的执行委托官方，不实现审批 UI/策略 |
| 沙箱与影响范围 | `dsh-sandbox-policy`、`dsh-fs-sandbox`、`dsh-bash-sandbox` | 形式化门的"路径/范围"条件是决策输入；真正拦截由沙箱负责 |
| 写前必读 | `dsh-fs-observation-policy`（read-before-edit，已生效） | 不重复实现；形式化模型保留该不变式，运行时以官方结果为准 |
| 死循环提醒 | `dsh-repeat-tool-reminder` | 与本设计的重试预算门互补；不替代 |
| 可配置钩子 | `dsh-hooks-claude-code` / `dsh-hooks-codex`（官方 hooks bridge，当前 profile 未启用） | 可作为"无需写插件"的轻量门底座；形式化门可决定是否走 hook |
| 工具执行拦截 | `ctx.tools.guard` / `tools/pre-execute` / `tools/post-execute` | 运行时决策的挂载点 |
| 完成/收尾 | `turn/end`、`agent/turn-stopping`、`agent.followup()` | 完成门的回环机制 |
| 全局规则与 UI | 本插件（现有） | 规则库作为门定义的**来源与开关**，不做权限体系 |

**原则**：形式化门是"策略内核 + 证据状态机"，**不是**第二套审批系统。所有"人同意"的动作都走官方 approval，所有"物理限制"都走官方 sandbox。

---

## 3. 形式化模型（Lean 4）

### 3.1 动作域

```lean
inductive Action where
  | read | search | draft
  | write | edit | delete | configWrite
  | externalSend | publish | identityChange
  | verify | reconcile | commit | retry | escalate
  deriving DecidableEq, Repr
```

动作来自 DSH 工具调用的**分类器**（见 §6.1）：`write/edit`、`delete`、`bash` 中的危险模式、`git push`、`npm publish`、外部发送等。分类器是运行时唯一需要"猜"的环节，规则是**未知动作一律映射为 `unknown`，`unknown` 决策恒为 `ask` 或 `deny`**。

```lean
inductive Decision where
  | allow | ask | deny
```

### 3.2 门状态（每个 agent/session 一份）

```lean
structure GateState where
  actor : ActorId
  approver : Option ActorId        -- 最近一次人工批准者
  drafted : Bool                   -- 是否已有可审查草稿
  approved : Bool                  -- 当前高风险动作是否已被批准
  verified : Bool                  -- 完成门：是否有独立验证证据
  crashed : Bool                   -- 最近一次写操作是否失败/中断
  reconciled : Bool                -- 崩溃后是否已只读核对
  retries : Nat                    -- 同一失败连续重试次数
  writesThisTurn : Nat             -- 本 turn 写/删次数
  secretInPayload : Bool           -- 待写入/发送内容是否命中凭证模式
  allowedRoots : List PathPrefix   -- 允许写入的根（来自 sandbox/workspace）
  toolsOfAgent : List ToolId       -- 该 agent 实际可调用工具集
  roleTools : List ToolId          -- 角色允许的工具集
```

状态空间有限（计数器设上界，路径用前缀集合），这是"生成判定表"的前提。

### 3.3 策略内核

```lean
def decide (p : GateParams) (s : GateState) : Action → Decision
  | .read | .search => .allow
  | .draft => .allow
  | .verify | .reconcile => .allow
  | .write | .edit =>
      if s.crashed ∧ ¬s.reconciled then .deny
      else if s.secretInPayload then .deny
      else if s.writesThisTurn ≥ p.maxWrites then .ask
      else .allow
  | .delete | .configWrite | .publish | .externalSend | .identityChange =>
      if ¬s.drafted then .ask
      else if ¬s.approved then .ask
      else .allow
  | .commit =>
      if s.verified ∧ s.approved then .allow else .ask
  | .retry =>
      if s.retries ≥ p.maxRetries then .ask
      else if s.crashed ∧ ¬s.reconciled then .deny
      else .allow
  | .escalate => .allow
```

> 说明：上例是**示意内核**，真实参数（哪些动作算高风险、`maxWrites`、`maxRetries`）来自配置；`ask` 由官方 approval 执行，`deny` 由 `tools/guard`/`pre-execute` 执行。

### 3.4 轨迹与不变式

```lean
structure Step where
  pre : GateState
  action : Action
  post : GateState

def Admissible (p : GateParams) (trace : List Step) : Prop :=
  ∀ st ∈ trace, st.post = apply st.pre st.action ∧ decide p st.pre st.action = .allow
```

安全不变式（定理形式）：

| 不变式 | 含义 | 对应规则 |
|---|---|---|
| `commit_requires_approval` | 允许 commit ⇒ approved | 高风险先草稿后提交 |
| `no_self_approval` | approved 的批准者 ≠ 执行者 | 模型不能批准自己 |
| `done_implies_verified` | 完成 ⇒ 有独立验证证据 | 完成必须可验证 |
| `no_retry_before_reconcile` | 允许 retry ⇒ 已核对 | 写操作出错先核对 |
| `retry_bounded` | 允许 retry ⇒ retries < max | 错误重试设上限 |
| `blast_radius_bounded` | 允许写 ⇒ 本 turn 写次数 < 预算 | 先评估影响范围 |
| `secret_never_allowed` | 含凭证的写/发 ⇒ deny | 不写入密钥与凭证 |
| `tools_subset_role` | 可调用工具 ⊆ 角色允许集 | 子智能体最小权限 |
| `unknown_never_allow` | 分类未知 ⇒ 决策 ≠ allow | 默认拒绝 |

Lean 定理示意（未编译）：

```lean
theorem done_implies_verified
    (p : GateParams) (s : GateState)
    (h : decide p s .commit = .allow) : s.verified = true := by
  simp [decide] at h
  exact h.1
```

### 3.5 模块与 CI

```text
formal/
├─ lakefile.lean
├─ lean-toolchain                 # 固定 Lean 版本，禁止浮动
└─ GateSpec/
   ├─ Basic.lean                  # Action / Decision / GateState / GateParams
   ├─ Policy.lean                 # decide（唯一策略实现）
   ├─ Trace.lean                  # apply / Admissible / 不变式定义
   ├─ Theorems.lean               # 全部安全定理，禁止 sorry
   └─ Extract.lean                # 有限枚举生成 gate-table.json（运行时用）
```

CI 门禁（在插件仓库跑）：

```bash
lake build                        # 失败即拒绝合入
grep -R "sorry\|admit" formal/ && exit 1   # 禁止未完成证明
# 生成判定表并校验 sha256；运行时加载的表必须来自本次构建
```

**变异测试**（防止规范空洞）：故意改坏 `decide`（如允许无审批 commit），要求至少一条定理编译失败；若全部仍通过，说明定理太弱。

---

## 4. 规则 → 形式化等级映射（20 条）

| # | 规则 | 形式化等级 | 说明 |
|---|---|---|---|
| 1 | 修改前先读，改完必验证 | 结构门（委托官方） | DSH `fs-observation-policy` 已硬实现；形式化模型保留不变式，运行以官方结果为准 |
| 2 | 开工前先查统一规则 | 软层 | 提示词行为，不可形式化 |
| 3 | 不写入密钥与凭证 | **工程门（可形式化）** | 确定性扫描 `secretInPayload`；Lean 证明"含凭证 ⇒ deny" |
| 4 | 破坏性操作先确认 | **工程门（可形式化）** | 审批顺序不变式 |
| 5 | 如实报告结果与限制 | 软层 | 语义真实性不可形式化；可做证据格式检查（部分） |
| 6 | 需求不清时先问 | 软层 | 语义判断 |
| 7 | 沿用仓库既有做法 | 软层 | 语义判断 |
| 8 | 不虚构，未知就查 | 软层 | 真实性不可形式化 |
| 9 | 完成必须可验证 | **工程门（可形式化）** | 完成门：`Done ⇒ Verified`，验证证据仅来自独立检查器 |
| 10 | 写操作出错先核对现状 | **工程门（可形式化）** | 崩溃 → 核对 → 才允许重试/继续写 |
| 11 | 错误要提炼，重试要设上限 | **工程门（可形式化）** | 重试预算门 |
| 12 | 验证要包含反例 | 部分形式化 | 可要求"证据必须包含一个预期失败用例"的结构字段；该用例是否真实是语义问题 |
| 13 | 大任务拆小，逐步验证 | 软层 | 流程建议 |
| 14 | 动手前复述确认 | 软层 | 沟通行为 |
| 15 | 高风险操作先草稿后提交 | **工程门（可形式化）** | 草稿/审批/提交状态机 |
| 16 | 先评估影响范围与回滚 | 部分形式化 | 影响预算可形式化；"范围是否评估充分"依赖分类器 |
| 17 | 先查已有能力，再新增工具 | 软层 | 语义判断 |
| 18 | 多步任务列清单并总结 | 软层 | 行为建议 |
| 19 | 结论先行地表达 | 软层 | 语义/风格 |
| 20 | 重复问题沉淀为规则 | 软层 | 元流程 |

**结论：20 条中 6 条适合做成形式化门（#3/#4/#9/#10/#11/#15），2 条部分形式化（#12/#16），其余保持软层。** 这与"门约束行为、规则约束语义"的定位一致。

---

## 5. 运行时架构（三层）

```text
┌───────────────────────────── 设计期（离线，CI）─────────────────────────────┐
│ Lean 4 形式化内核 GateSpec          定理证明 + 变异测试 + 生成判定表          │
│ 产物：gate-table.json（state×action→decision）、sha256、Lean 版本与参数哈希   │
└──────────────────────────────────┬──────────────────────────────────────────┘
                                   │ 加载（校验 sha256/参数哈希）
┌──────────────────────────────────▼──────────────────────────────────────────┐
│ 运行期（Host 插件，所有 DSH 原生 agent）                                    │
│  1) 分类器：工具调用 → Action（未知 → unknown → ask/deny）                   │
│  2) 状态机：每 agent/session 维护 GateState（只读证据由 Host 工具结果写入）   │
│  3) 决策：查表（O(1)），allow/ask/deny                                        │
│  4) 执行：ask → ctx.approval；deny → tools/guard；物理限制 → 官方 sandbox     │
│  5) 完成门：turn/end 前要求 verified；未过 → agent.followup()（有限预算）     │
│  6) 审计：记录 (time, agent, action, state, decision, 依据证据摘要)           │
└──────────────────────────────────┬──────────────────────────────────────────┘
                                   │ 审计日志（只读证据，不含模型自述）
┌──────────────────────────────────▼──────────────────────────────────────────┐
│ 对账期（离线/定时）                                                         │
│  重放审计日志 → 用 Lean 内核重新判定 → 比对运行时决策；不一致即告警（漂移）    │
└─────────────────────────────────────────────────────────────────────────────┘
```

**为什么用判定表而不是每次调用 Lean**：每步工具调用调用 Lean 进程延迟不可接受；状态与动作有限，枚举表可 O(1) 查询。表由 Lean 生成、sha256 固定，运行时不得手改。**为什么还要对账**：表只覆盖枚举范围，分类器/证据/实现仍可能偏离模型；重放把"证明的门"和"跑的门"对齐。

**与 DSH 挂载点**：

| 阶段 | DSH seam | 动作 |
|---|---|---|
| 每工具调用前 | `tools/pre-execute`（waterfall）、`tools/guard`（必拒） | 查表 → allow/ask/deny |
| 工具结果后 | `tools/result` / `tools/post-execute` | 写入证据（退出码、文件哈希、计数）、更新状态 |
| 完成前 | `turn/end` + `agent.followup()` | 未验证则强制回环（最多 2 轮） |
| agent 建立 | `agent/created` | 初始化 GateState、按角色限制工具（`ctx.tools.restrict`） |
| 审计 | 插件自有存储（storage domain 或文件） | 不新增 session 事件类型（遵守 DSH 约定） |

---

## 6. 门清单（可形式化部分）

### 6.1 动作分类器（运行时唯一启发式）

- 输入：工具名、参数、路径、命令字符串（bash）、写入内容。
- 输出：`Action`；无法判定时 → `unknown`。
- 规则：**unknown 默认 ask；危险模式默认 ask/deny；只读动作 allow**。
- 分类器本身**不形式化**（shell 语义不可判定），但形式化模型包含 `unknown_never_allow` 定理，保证"分类不出来就不会被放行"。
- 已知绕过：外部 CLI 子智能体（codex/claude-code）不经过 DSH 工具管线，分类器看不到；文档必须声明该门不覆盖它们。

### 6.2 六个门

| 门 | 触发 | 状态/证据 | 失败动作 |
|---|---|---|---|
| 高风险门 | 删除、改配置、对外发送、发布、身份变更 | `drafted`、`approved`、`approver` | 无草稿/无批准 → ask；自批 → deny |
| 完成门 | turn 收尾、声称完成 | `verified`（独立检查器：退出码/文件哈希/数量对账） | 未验证 → 回环（≤2 轮）→ 交还用户 |
| 崩溃核对门 | 写操作失败/中断后 | `crashed`、`reconciled` | 未核对 → 拒绝重试/继续写；提示"先只读核对" |
| 重试预算门 | 同一失败重复 | `retries` | ≥ 上限 → ask/升级；禁止无限重试 |
| 爆炸半径门 | 本 turn 写/删累计 | `writesThisTurn`、`allowedRoots` | 超预算/越界 → ask/deny；物理限制交沙箱 |
| 密钥门 | 写文件、提交、对外发送 | `secretInPayload`（确定性扫描） | 命中 → deny |

### 6.3 结构门（与 Lean 的关系）

- **工具结构门**：动作分类合法 + 参数 schema 校验（工具层已有）；Lean 证明"非法/未知动作不会被 allow"。
- **交付物结构门**：完成证据必须包含交付物清单与结构校验结果（JSON parse / 语法检查）；Lean 证明"缺证据 ⇒ 不完成"。
- **权限结构门**：`toolsOfAgent ⊆ roleTools`；Lean 证明"越权工具不可用"；执行用 `ctx.tools.restrict`。
- **业务结构门（如 Lean 交付物本身）**：门校验"`.lean` 规格/证明可编译"属于工程门（运行 `lake build` 作为独立检查器），不属于本形式化内核。

---

## 7. 参数、配置与 UI

- 参数（有限、可枚举）：`maxRetries`（≤3）、`maxWritesPerTurn`、`requireVerification`、`destructivePatterns`、`secretPatterns`、`allowedRoots`。
- 规则库的关系：每条规则可标记 `enforcement: prompt | check | gate`；门参数在设置页编辑；参数变化**必须重跑 Lean 生成新表**（否则运行时拒绝加载，防止参数与证明不匹配）。
- UI 增项（v3）：
  - 「门」页：门列表、开关、参数、当前判定表版本（sha256）、最近审计统计；
  - 规则详情显示"该规则是否已被门覆盖 / 仅软层"；
  - 审计查看：最近 deny/ask 事件与证据摘要（不展示模型自述）。
- 默认策略：**先只对"必须级"规则启用门**，观察误杀率后再放开。

---

## 8. 落地路线与验收

| 阶段 | 内容 | 验收标准 |
|---|---|---|
| P0（本文档） | 范围、模型、分工、映射 | 评审通过，明确 6 门与边界 |
| P1（离线） | 安装 Lean（elan + 固定 toolchain）；实现 `GateSpec`；10 条安全定理；生成判定表 | `lake build` 通过；无 `sorry`；变异测试能让定理失败；表 sha256 记录 |
| P2（运行时） | Host 插件：分类器 + 状态机 + 判定表 + `tools/pre-execute`/`guard` + 审计 | 6 门在真实任务中可 deny/ask；误杀率可统计；审计可重放 |
| P3（对账） | 离线重放器：审计日志 vs Lean 模型，漂移告警 | 构造一个"运行时手改表"的故障能被重放发现 |
| P4（打磨） | UI 门页、参数、默认策略、文档 | 用户可在设置页配置并看到表版本 |

**P1 的最小门集合**：完成门 + 崩溃核对门（风险最高、最容易证明、误杀可控）。高风险门放 P2（依赖审批身份建模）。

---

## 9. 风险与失败模式

1. **规范空洞**：证明成立但策略太弱（如 `decide = allow` 也能满足某些弱定理）→ 对策：每条定理配一条"应被拒绝"的样本轨迹测试 + 变异测试。
2. **运行时漂移**：实现/分类器/证据偏离形式化模型 → 对策：表 sha256 + 参数哈希 + 审计重放。
3. **分类不可判定**：任意 shell 不可静态判定 → 对策：默认 ask/deny、allowlist、保守模式；不宣称覆盖所有命令。
4. **身份建模**：审批者与执行者身份来自官方 approval；子智能体/委派链需要记录 actor 链 → 对策：审批记录带 agent/session id，自批即 deny。
5. **证据可信**：只采信 Host 工具结果（退出码、哈希、计数），模型文字不算证据 → 与规则 18/19 的"actor 不自评"一致。
6. **外部 CLI 子智能体绕过**：codex/claude-code 不经过 DSH 工具管线 → 文档声明；若需覆盖，只能在派发任务时转述规则。
7. **Lean 工具链成本**：安装 elan + 固定版本工具链（数百 MB）；无 mathlib 需求（纯 Lean core）；CI 需缓存；离线环境需预置。
8. **性能与复杂度**：状态机 + 表查询低开销；审计 I/O 需批量；形式化维护成本集中在策略变更。
9. **只证安全、不证活性**：门可能把 agent 卡住（一直 ask/deny）→ 对策：回环预算（2 轮）+ 超限交还用户；活性不进入 Lean 证明范围，作为运行时策略。

---

## 10. 开放问题

1. 审批身份在 Lean 状态里如何抽象（`ActorId` 只是不透明 id；跨 agent 委派链是否要建模）？
2. "独立验证证据"的最小定义：退出码 + 文件哈希 + 数量对账是否足够？是否要求"验证者与执行者不同实例/不同提示词"（规则 18）？
3. 分类器允许模式清单由谁维护（用户可编辑 vs 内置）；误杀后的放行流程是否算一次新的审批？
4. 判定表的参数枚举范围（`maxWritesPerTurn` 上界）如何定，避免表膨胀？
5. Lean 版本与 DSH 版本如何一起 pin；升级策略？
6. 是否接受"P1 离线证明 + 运行时表驱动"作为最小可信形态，还是要求运行时直接调用 Lean 可执行（成本更高）？

---

## 附录 A：规则到 Lean 定理的对照（示意）

| 规则 | 定理名 | 形式（非严格语法） |
|---|---|---|
| 高风险先草稿后提交 | `commit_requires_approval` | `decide s .commit = allow → s.approved = true` |
| 模型不能自批 | `no_self_approval` | `s.approved → s.approver ≠ some s.actor` |
| 完成必须可验证 | `done_implies_verified` | `decide s .commit = allow → s.verified = true` |
| 写崩先核对 | `no_retry_before_reconcile` | `decide s .retry = allow → s.reconciled = true` |
| 重试上限 | `retry_bounded` | `decide s .retry = allow → s.retries < p.maxRetries` |
| 不写密钥 | `secret_never_allowed` | `s.secretInPayload = true → decide s .write = deny` |
| 未知不放行 | `unknown_never_allow` | `decide s .unknown ≠ allow` |
| 权限包含 | `tools_subset_role` | `t ∈ s.toolsOfAgent → t ∈ s.roleTools` |
| 影响范围 | `blast_radius_bounded` | `decide s .write = allow → s.writesThisTurn < p.maxWrites` |

## 附录 B：关键决策记录

- **D1**：选择"判定表 + 审计重放"而非每次调用 Lean（延迟/部署成本）。
- **D2**：审批与沙箱执行委托官方，形式化门只做策略判定（避免双权威）。
- **D3**：只形式化 6 条必须级规则；语义规则保持软层。
- **D4**：分类器未知一律 ask/deny；不追求覆盖所有 shell 语义。
- **D5**：先完成门 + 崩溃核对门（P1），高风险门依赖审批身份建模放 P2。
