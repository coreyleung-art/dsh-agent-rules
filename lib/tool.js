/**
 * agent-rules — the model-facing `agent_rules` tool.
 *
 * Read-only by design: rules are user-owned data maintained in Settings. The
 * tool exists so every agent can retrieve the full text that the system-prompt
 * index only summarizes.
 */
import { RulesError, toolGetText, toolListText, toolSearchText } from './rules.js'

export const TOOL_NAME = 'agent_rules'

/** Render any thrown value without trusting its string coercion. */
function messageOf(error) {
  if (error instanceof Error && typeof error.message === 'string' && error.message !== '') return error.message
  try {
    return String(error)
  } catch {
    return 'unknown error'
  }
}

/** Build the tool definition bound to one store. */
export function buildToolDefinition(store) {
  return {
    name: TOOL_NAME,
    description:
      '查询适用于所有智能体的统一规则（规则由用户在设置页维护，系统提示中只有规则索引）。'
      + '开始任何任务前先调用 action:"list" 读取规则全文并遵守；需要定位某条规则时用 action:"search" 或 action:"get"。'
      + '规则只读，本工具不能新增、修改或删除规则。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'get', 'search'],
          description: 'list=列出启用规则全文（默认）；get=按 id 读取一条；search=按关键词检索标题、正文与分类。',
        },
        id: {
          type: 'string',
          description: 'action:"get" 时必填的规则 id（形如 rule-xxxx，可从 list/search 结果获取）。',
        },
        query: {
          type: 'string',
          description: 'action:"search" 时必填的关键词；大小写不敏感，匹配标题、正文与分类。',
        },
        category: {
          type: 'string',
          description: '可选：只返回该分类的规则，例如 general / workflow / security / coding / communication。',
        },
        includeDisabled: {
          type: 'boolean',
          description: '默认 false，只含启用规则；true 时连同已停用的规则一起返回。',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(args, value) {
        const text = value !== null && typeof value === 'object' && typeof value.text === 'string' ? value.text : ''
        return [{ type: 'text', text }]
      },
    },
    async execute(args) {
      const input = args !== null && typeof args === 'object' ? args : {}
      const action = input.action === 'get' || input.action === 'search' ? input.action : 'list'
      const includeDisabled = input.includeDisabled === true
      let rules
      try {
        rules = store.snapshot().rules
      } catch (error) {
        const code = error instanceof RulesError ? error.code : 'INTERNAL'
        return {
          text: '# 规则库读取失败\n\n无法读取统一规则库（' + code + '）：' + messageOf(error)
            + '\n\n请告知用户检查规则数据文件后再继续；不要猜测规则内容。',
          action,
          count: 0,
          error: true,
        }
      }
      if (action === 'get') {
        const result = toolGetText(rules, input.id)
        return { text: result.text, action, count: result.found ? 1 : 0, found: result.found }
      }
      if (action === 'search') {
        const result = toolSearchText(rules, input.query, { includeDisabled })
        return { text: result.text, action, count: result.count, total: result.total }
      }
      const result = toolListText(rules, {
        includeDisabled,
        category: typeof input.category === 'string' ? input.category : '',
      })
      return {
        text: result.text,
        action,
        count: result.count,
        total: result.total,
        truncated: result.truncated,
      }
    },
  }
}
