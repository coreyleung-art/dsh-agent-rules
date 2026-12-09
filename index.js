/**
 * agent-rules — Host half.
 *
 * One user-maintained rule library, applied to every agent:
 *  - a global system-prompt section (`agent-rules:global`, order 100) that
 *    indexes the enabled rules, so every agent sees them before it works;
 *  - the global `agent_rules` tool that returns the full rule text;
 *  - a same-origin HTTP API (`/agent-rules/api`) for the Settings page, where
 *    the user maintains the library.
 *
 * The rule document lives at `<profile dir>/agent-rules/rules.json` and is
 * owned by this plugin alone. The Client half never touches the file.
 */
import { createHost } from './lib/http.js'
import { digestText } from './lib/rules.js'
import { getStore } from './lib/store.js'
import { buildToolDefinition } from './lib/tool.js'

/** Section name; a single global index shared by every agent. */
const SECTION_NAME = 'agent-rules:global'

/** Ordered right after the deployment persona and before policy sections. */
const SECTION_ORDER = 100

const log = (...args) => {
  try {
    console.warn('[agent-rules]', ...args)
  } catch {
    // Logging must not affect prompt assembly.
  }
}

/**
 * Register the rule index section, the `agent_rules` tool, and (when the
 * profile has a web server) the Settings HTTP API.
 * @param {object} ctx Cordis context
 */
export function apply(ctx) {
  const store = getStore(ctx)

  // Global system-prompt index. The text is a function, so the next model step
  // after a rule change assembles the current library without any event wiring.
  ctx.effect(() => ctx.systemPrompt.section({
    name: SECTION_NAME,
    order: SECTION_ORDER,
    text: () => {
      try {
        return digestText(store.snapshot().rules)
      } catch (error) {
        log('failed to render the rule index:', error)
        return '## 统一规则索引（所有智能体适用）\n\n规则库读取失败，请用户检查 agent-rules 数据文件；不要猜测规则内容。'
      }
    },
  }), 'agent-rules: global system-prompt index')

  // Global tool: every agent, including subagents and delegated workflow
  // agents, resolves tools from the root registry.
  ctx.effect(() => ctx.tools.register(buildToolDefinition(store)), 'agent-rules: agent_rules tool')

  // The Settings page is optional: a headless profile has no web server, and
  // the rule index/tool above must keep working there.
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => createHost(webCtx, store), 'agent-rules: settings http api')
  })
}

export const inject = ['tools', 'systemPrompt']
