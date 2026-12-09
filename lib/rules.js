/**
 * agent-rules — rule model, validation, and model-facing rendering.
 *
 * Pure functions only: no Cordis, no filesystem. Both the RuleStore and the
 * `agent_rules` tool import this module, so the same rules produce the same
 * text in the system-prompt index, the tool result, and the Settings preview.
 *
 * The rule document is user-owned data. Every field is normalized and bounded
 * here; a malformed record never reaches the model or the UI.
 */

/** Allowed severity values, strongest first. */
export const SEVERITIES = ['must', 'should', 'may']

/** Chinese labels used in model-facing text and the digest. */
export const SEVERITY_LABELS = {
  must: '必须',
  should: '应该',
  may: '建议',
}

/** Hard limits shared with the Client half through the CONTRACT. */
export const LIMITS = {
  maxRules: 200,
  title: 120,
  content: 8000,
  category: 40,
}

/** System-prompt index budget. */
export const DIGEST = {
  maxRules: 40,
  summaryChars: 80,
}

/** Tool output budget. */
export const TOOL = {
  listMaxChars: 12000,
  searchMaxChars: 600,
  searchMaxResults: 20,
  getMaxChars: 8000,
}

/** Category values suggested by the UI; any short string is accepted. */
export const DEFAULT_CATEGORY = 'general'

/** Typed failure with a stable code the HTTP layer maps to a status. */
export class RulesError extends Error {
  /**
   * @param {string} code VALIDATION | NOT_FOUND | LIMIT | CONFLICT | INTERNAL
   * @param {string} message user-facing reason
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details) {
    super(message)
    this.name = 'RulesError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

/** Whether a value is a plain object (not an array, not null). */
export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** String coercion that never throws. */
function stringOf(value) {
  return typeof value === 'string' ? value : ''
}

/** Remove control, bidi and invisible formatting characters (prompt-safety). */
function stripControl(value) {
  return value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g, '')
}

/** Collapse internal whitespace runs into single spaces (titles / categories). */
function collapseWhitespace(value) {
  return value.replace(/\s+/g, ' ').trim()
}

/**
 * Validate and normalize the writable fields of one rule.
 * Unknown fields are dropped; defaults fill optional ones.
 * @param {unknown} input
 * @returns {{ title: string, content: string, category: string, severity: string, enabled: boolean }}
 */
export function normalizeRuleInput(input) {
  if (!isPlainObject(input)) {
    throw new RulesError('VALIDATION', '规则数据必须是 JSON 对象。')
  }
  const title = collapseWhitespace(stripControl(stringOf(input.title)))
  if (title === '') throw new RulesError('VALIDATION', '规则标题不能为空。')
  if (title.length > LIMITS.title) {
    throw new RulesError('VALIDATION', '规则标题过长（上限 ' + String(LIMITS.title) + ' 字符）。')
  }

  const content = stripControl(stringOf(input.content).replace(/\r\n?/g, '\n')).trim()
  if (content === '') throw new RulesError('VALIDATION', '规则正文不能为空。')
  if (content.length > LIMITS.content) {
    throw new RulesError('VALIDATION', '规则正文过长（上限 ' + String(LIMITS.content) + ' 字符）。')
  }

  const rawCategory = collapseWhitespace(stripControl(stringOf(input.category)))
  const category = rawCategory === '' ? DEFAULT_CATEGORY : rawCategory
  if (category.length > LIMITS.category) {
    throw new RulesError('VALIDATION', '规则分类过长（上限 ' + String(LIMITS.category) + ' 字符）。')
  }

  const severity = stringOf(input.severity)
  if (!SEVERITIES.includes(severity)) {
    throw new RulesError('VALIDATION', '严重级别必须是 ' + SEVERITIES.join(' / ') + ' 之一。')
  }

  let enabled = true
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') {
      throw new RulesError('VALIDATION', 'enabled 必须是布尔值。')
    }
    enabled = input.enabled
  }
  return { title, content, category, severity, enabled }
}

/** Generate a fresh rule id. */
function createRuleId(now) {
  const random = Math.random().toString(36).slice(2, 6)
  return 'rule-' + Math.max(0, now).toString(36) + '-' + (random === '' ? '0000' : random)
}

/** Build a new rule record from validated fields. */
export function createRule(fields, options = {}) {
  const now = typeof options.now === 'number' ? options.now : Date.now()
  return {
    id: typeof options.id === 'string' && /^[a-z0-9-]{1,64}$/i.test(options.id) ? options.id.toLowerCase() : createRuleId(now),
    title: fields.title,
    content: fields.content,
    category: fields.category,
    severity: fields.severity,
    enabled: fields.enabled,
    createdAt: now,
    updatedAt: now,
  }
}

/** Return a new rule record with updated fields and a fresh updatedAt. */
export function updateRule(rule, fields, options = {}) {
  const now = typeof options.now === 'number' ? options.now : Date.now()
  return {
    id: rule.id,
    title: fields.title,
    content: fields.content,
    category: fields.category,
    severity: fields.severity,
    enabled: fields.enabled,
    createdAt: typeof rule.createdAt === 'number' ? rule.createdAt : now,
    updatedAt: now,
  }
}

/**
 * Validate a stored rule while loading. Invalid records are dropped rather than
 * poisoning the whole document; valid fields are normalized in place.
 * @param {unknown} raw
 * @returns {object | undefined}
 */
export function sanitizeStoredRule(raw) {
  if (!isPlainObject(raw)) return undefined
  let fields
  try {
    fields = normalizeRuleInput(raw)
  } catch (error) {
    return undefined
  }
  const id = stringOf(raw.id)
  if (!/^[a-z0-9-]{1,64}$/i.test(id)) return undefined
  const createdAt = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now()
  const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt
  return {
    id: id.toLowerCase(),
    title: fields.title,
    content: fields.content,
    category: fields.category,
    severity: fields.severity,
    enabled: fields.enabled,
    createdAt,
    updatedAt,
  }
}

/** Normalize a whole stored document, tolerating older/invalid shapes. */
export function normalizeDocument(value) {
  const document = isPlainObject(value) ? value : {}
  const rawRules = Array.isArray(document.rules) ? document.rules : []
  const rules = []
  let invalid = 0
  let overflow = 0
  for (const raw of rawRules) {
    const rule = sanitizeStoredRule(raw)
    if (rule === undefined) {
      invalid += 1
      continue
    }
    if (rules.length >= LIMITS.maxRules) {
      overflow += 1
      continue
    }
    rules.push(rule)
  }
  const updatedAt = typeof document.updatedAt === 'number' && Number.isFinite(document.updatedAt)
    ? document.updatedAt
    : 0
  const documentResult = { schemaVersion: 1, updatedAt, rules }
  Object.defineProperty(documentResult, 'loadStats', {
    value: { invalid, overflow },
    enumerable: false,
  })
  return documentResult
}

/** First non-empty line of the content, clipped for the digest. */
export function summaryOf(content) {
  const lines = stringOf(content).split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed !== '') {
      return trimmed.length > DIGEST.summaryChars
        ? trimmed.slice(0, DIGEST.summaryChars - 1).trimEnd() + '…'
        : trimmed
    }
  }
  return ''
}

/** Enabled rules in document order. */
export function enabledRules(rules) {
  return (Array.isArray(rules) ? rules : []).filter((rule) => rule !== null && typeof rule === 'object' && rule.enabled === true)
}

/**
 * The text injected into every agent's system prompt: a bounded index, never
 * the full rule bodies (those come from the `agent_rules` tool).
 * @param {object[]} rules
 * @param {{ maxRules?: number }} [options]
 * @returns {string}
 */
export function digestText(rules, options = {}) {
  const maxRules = Number.isInteger(options.maxRules) && options.maxRules > 0 ? options.maxRules : DIGEST.maxRules
  const enabled = enabledRules(rules)
  const header = '## 统一规则索引（所有智能体适用）'
  if (enabled.length === 0) {
    return header + '\n\n当前没有启用中的规则。'
  }
  const shown = enabled.slice(0, maxRules)
  const lines = [
    header,
    '',
    '以下规则由用户维护，适用于所有智能体（含子智能体和被委托的 agent）。开始任何任务前必须先读取并遵守。',
    '这里只是索引（共 ' + String(enabled.length) + ' 条启用规则），完整内容请调用 agent_rules 工具（action: "list"）。',
    '',
  ]
  for (const rule of shown) {
    const severity = SEVERITY_LABELS[rule.severity] ?? rule.severity
    const summary = summaryOf(rule.content)
    lines.push('- 【' + severity + '】' + rule.title + (summary === '' ? '' : ' — ' + summary))
  }
  if (enabled.length > shown.length) {
    lines.push('', '（另有 ' + String(enabled.length - shown.length) + ' 条启用规则未列出，请用 agent_rules 工具查看全部。）')
  }
  lines.push('', '开始任何任务前先读取并遵守这些规则；规则变化后以最新内容为准。')
  return lines.join('\n')
}

/** One line describing a rule's metadata. */
function ruleMeta(rule) {
  return 'id: ' + rule.id + '，分类: ' + rule.category + '，状态: ' + (rule.enabled ? '启用' : '停用') + '，更新于 ' + new Date(rule.updatedAt).toISOString()
}

/** Format one full rule block. */
function ruleBlock(rule, index) {
  const severity = SEVERITY_LABELS[rule.severity] ?? rule.severity
  const lines = [
    '### ' + String(index) + '. 【' + severity + '】' + rule.title,
    ruleMeta(rule),
    '',
    rule.content,
  ]
  return lines.join('\n')
}

/** Clip a string to max chars with an explicit ellipsis. */
function clip(value, maxChars) {
  const text = stringOf(value)
  if (text.length <= maxChars) return { text, truncated: false }
  return { text: text.slice(0, Math.max(0, maxChars - 1)).trimEnd() + '…', truncated: true }
}

/**
 * Full text of the enabled rules for the `list` tool action, bounded by a
 * character budget. Truncation is always stated explicitly.
 * @param {object[]} rules
 * @param {{ includeDisabled?: boolean, category?: string, maxChars?: number }} [options]
 * @returns {{ text: string, count: number, total: number, truncated: boolean }}
 */
export function toolListText(rules, options = {}) {
  const includeDisabled = options.includeDisabled === true
  const category = typeof options.category === 'string' ? options.category.trim().toLowerCase() : ''
  const maxChars = Number.isInteger(options.maxChars) && options.maxChars > 0 ? options.maxChars : TOOL.listMaxChars
  const all = (Array.isArray(rules) ? rules : []).filter((rule) => rule !== null && typeof rule === 'object')
  const selected = all.filter((rule) => (includeDisabled || rule.enabled === true) && (category === '' || String(rule.category).toLowerCase() === category))
  if (selected.length === 0) {
    const reason = all.length === 0
      ? '规则库为空。'
      : '没有符合筛选条件的规则' + (includeDisabled ? '' : '（默认只包含启用中的规则；需要查看停用规则请设置 includeDisabled=true）') + '。'
    const header = '# 智能体统一规则\n\n' + reason
    return { text: header, count: 0, total: all.length, truncated: false }
  }
  const lines = [
    '# 智能体统一规则（共 ' + String(selected.length) + ' 条）',
    '',
    '这些规则约束所有智能体，开始工作前必须阅读并遵守；任务中涉及相关操作时重新核对。',
    '',
  ]
  let budget = maxChars - lines.join('\n').length
  let included = 0
  let truncated = false
  for (let index = 0; index < selected.length; index += 1) {
    const rule = selected[index]
    const block = ruleBlock(rule, index + 1)
    if (block.length <= budget) {
      lines.push(block, '')
      budget -= block.length + 1
      included += 1
      continue
    }
    if (budget > 400) {
      const clipped = clip(block, budget)
      lines.push(clipped.text)
      budget = 0
      included += 1
      truncated = true
    }
    const remaining = selected.length - included
    if (remaining > 0) {
      lines.push('', '（输出已达长度上限，另有 ' + String(remaining) + ' 条规则未显示；请用 action:"search" 或 action:"get" 定位具体规则。）')
      truncated = true
    }
    break
  }
  return { text: lines.join('\n').trim(), count: included, total: all.length, truncated }
}

/**
 * Search across enabled (or all) rules and render bounded snippets.
 * @param {object[]} rules
 * @param {string} query
 * @param {{ includeDisabled?: boolean, maxChars?: number, maxResults?: number }} [options]
 * @returns {{ text: string, count: number, total: number }}
 */
export function toolSearchText(rules, query, options = {}) {
  const needle = stringOf(query).trim()
  if (needle === '') {
    return { text: '# 规则检索\n\n请提供 query 参数（大小写不敏感，匹配标题、正文与分类）。', count: 0, total: 0 }
  }
  const includeDisabled = options.includeDisabled === true
  const maxChars = Number.isInteger(options.maxChars) && options.maxChars > 0 ? options.maxChars : TOOL.searchMaxChars
  const maxResults = Number.isInteger(options.maxResults) && options.maxResults > 0 ? options.maxResults : TOOL.searchMaxResults
  const lower = needle.toLowerCase()
  const all = (Array.isArray(rules) ? rules : []).filter((rule) => rule !== null && typeof rule === 'object')
  const matches = []
  for (const rule of all) {
    if (!includeDisabled && rule.enabled !== true) continue
    const haystack = (String(rule.title) + '\n' + String(rule.content) + '\n' + String(rule.category)).toLowerCase()
    const hit = haystack.indexOf(lower)
    if (hit === -1) continue
    matches.push({ rule, hit })
    if (matches.length >= maxResults) break
  }
  if (matches.length === 0) {
    return {
      text: '# 规则检索：' + needle + '\n\n没有命中任何规则。' + (includeDisabled ? '' : '（默认不检索停用规则；如需包含请设置 includeDisabled=true。）'),
      count: 0,
      total: 0,
    }
  }
  const lines = ['# 规则检索：' + needle + '（命中 ' + String(matches.length) + ' 条）', '']
  for (const { rule } of matches) {
    const severity = SEVERITY_LABELS[rule.severity] ?? rule.severity
    const content = String(rule.content)
    const index = content.toLowerCase().indexOf(lower)
    let snippet
    if (index === -1) {
      snippet = summaryOf(content)
    } else {
      const start = Math.max(0, index - 160)
      const end = Math.min(content.length, index + needle.length + 440)
      snippet = (start > 0 ? '…' : '') + content.slice(start, end).replace(/\s+/g, ' ').trim() + (end < content.length ? '…' : '')
    }
    const clipped = clip(snippet, maxChars).text
    lines.push('### 【' + severity + '】' + rule.title + '  (id: ' + rule.id + '，分类: ' + rule.category + '，' + (rule.enabled ? '启用' : '停用') + ')')
    lines.push('> ' + clipped)
    lines.push('')
    if (lines.join('\n').length > maxChars * Math.max(1, Math.min(matches.length, 8))) break
  }
  if (matches.length === maxResults && all.length > matches.length) {
    lines.push('（最多显示 ' + String(maxResults) + ' 条命中；可缩小 query 或使用 action:"get" 读取全文。）')
  }
  return { text: lines.join('\n').trim(), count: matches.length, total: all.length }
}

/**
 * Full text of one rule for the `get` tool action.
 * @param {object[]} rules
 * @param {string} id
 * @returns {{ text: string, found: boolean }}
 */
export function toolGetText(rules, id) {
  const target = stringOf(id).trim().toLowerCase()
  const all = (Array.isArray(rules) ? rules : []).filter((rule) => rule !== null && typeof rule === 'object')
  if (target === '') {
    return { text: '# 规则详情\n\n请提供 id 参数（可从 action:"list" 的结果中获取）。', found: false }
  }
  const rule = all.find((candidate) => String(candidate.id).toLowerCase() === target)
  if (rule === undefined) {
    return { text: '# 规则详情\n\n没有找到 id 为 "' + target + '" 的规则。可先用 action:"list" 或 action:"search" 查找。', found: false }
  }
  const severity = SEVERITY_LABELS[rule.severity] ?? rule.severity
  const text = [
    '# 【' + severity + '】' + rule.title,
    ruleMeta(rule),
    '',
    rule.content,
  ].join('\n')
  return { text: clip(text, TOOL.getMaxChars).text, found: true }
}

/**
 * Render the digest that the Settings page shows as a preview. Identical to
 * the system-prompt injection by construction.
 * @param {object[]} rules
 * @returns {{ text: string, chars: number }}
 */
export function previewText(rules) {
  const text = digestText(rules)
  return { text, chars: text.length }
}
