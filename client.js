/**
 * Agent Rules — Client half.
 *
 * Renders the 「智能体规则」 section in DSH Settings (`settings.section`, id
 * `agent-rules`, order 30). The user keeps one rule library shared by every
 * agent; the Host half injects a short index into all system prompts and
 * exposes the read-only `agent_rules` tool.
 *
 * Data channel: same-origin HTTP only (`/agent-rules/api/...`), never a Remote
 * service. Reads are plain GET; writes are POST with the CSRF header
 * `x-agent-rules: 1`. Every failure (transport or `{ok:false,code,error}`) is
 * surfaced inline next to the action that caused it.
 *
 * Style: only the CONTRACT §7 theme alias tokens, class prefix `ar-`, and a
 * `<style>` element rendered by the component so unmounting removes the
 * stylesheet. No host DOM access or body writes, no HTML injection.
 */

window.__ModuleLoader__.load({
  id: 'dsh-agent-rules',
  factory(require) {
    'use strict'

    const React = require('react')
    const h = React.createElement

    const NS = 'agent-rules'
    const SECTION_ID = 'agent-rules'
    const API_BASE = '/agent-rules/api'
    const WRITE_HEADER = { 'content-type': 'application/json', 'x-agent-rules': '1' }
    const FALLBACK_LIMITS = { maxRules: 200, titleMax: 120, contentMax: 8000, categoryMax: 40 }
    const CATEGORY_SUGGESTIONS = ['general', 'security', 'coding', 'communication', 'files']
    const SEVERITIES = ['must', 'should', 'may']

    /** Set by `apply`; the section component prefers the shell-provided `t`. */
    let boundT = null

    // ---------------------------------------------------------------- locale

    const ZH = {
      'nav.label': '智能体规则',
      'page.title': '智能体规则',
      'page.lead': '这些规则会注入到所有 DSH 内建智能体（含子智能体）的系统提示索引中；智能体也可以调用 agent_rules 工具查询规则全文。',
      'page.stats': '共 {total} 条 · 启用 {enabled} 条',

      'toolbar.new': '新建规则',
      'toolbar.refresh': '刷新',
      'toolbar.seed': '添加示例规则',
      'toolbar.seeding': '正在添加…',
      'toolbar.limit': '已达上限（{max} 条）',

      'state.loading': '正在加载规则…',
      'state.retry': '重试',
      'state.emptyTitle': '还没有规则',
      'state.emptyLead': '先新建一条规则，或添加示例规则快速开始。',

      'notice.saved': '已保存',
      'notice.deleted': '已删除',
      'notice.seeded': '示例规则已添加',
      'notice.seedNoop': '示例规则已存在，没有新增内容',

      'editor.createTitle': '新建规则',
      'editor.editTitle': '编辑规则',
      'editor.titleLabel': '标题',
      'editor.titlePlaceholder': '例如：改文件前先读文件',
      'editor.categoryLabel': '分类',
      'editor.categoryPlaceholder': 'general',
      'editor.categoryHint': '可选。用于分组，例如 general / security / coding。',
      'editor.severityLabel': '严重级别',
      'editor.contentLabel': '规则正文',
      'editor.contentPlaceholder': '写清什么情况下必须怎么做、不能怎么做。可以分段。',
      'editor.enabledLabel': '启用',
      'editor.required': '必填',
      'editor.save': '保存',
      'editor.saving': '保存中…',
      'editor.cancel': '取消',
      'editor.counter': '{count} / {max} 字符',
      'editor.validateTitle': '请填写标题（1–{max} 个字符）。',
      'editor.validateContent': '请填写规则正文（1–{max} 个字符）。',
      'editor.validateCategory': '分类最多 {max} 个字符。',

      'severity.must': '必须',
      'severity.should': '应该',
      'severity.may': '建议',

      'rule.enabledState': '已启用',
      'rule.disabledState': '已停用',
      'rule.toggleAria': '切换启用状态：{title}',
      'rule.moveUpAria': '上移：{title}',
      'rule.moveDownAria': '下移：{title}',
      'rule.editAria': '编辑：{title}',
      'rule.deleteAria': '删除：{title}',
      'rule.deleteTitle': '删除规则',
      'rule.deleteConfirm': '确认删除「{title}」？',
      'rule.deleteYes': '确认删除',
      'rule.deleteNo': '取消',
      'rule.categoryTitle': '分类',
      'rule.untitled': '（未命名规则）',
      'rule.listAria': '规则列表',

      'preview.title': '智能体看到的索引',
      'preview.note': '这段索引会注入每个智能体的系统提示；点开读取 Host 实际注入的文本。',
      'preview.loading': '正在读取索引…',
      'preview.empty': '当前没有启用中的规则。',
      'preview.chars': '共 {chars} 字符',
      'preview.refresh': '刷新预览',

      'foot.dataFile': '数据文件',
      'foot.maxRules': '最多 {max} 条规则',

      'err.network': '无法连接到服务，请检查页面连接后重试。',
      'err.networkDetail': '无法连接到服务（{error}），请重试。',
      'err.badResponse': '服务返回了无法识别的响应，请刷新后重试。',
      'err.fallbackDetail': '操作失败：{error}',
      'err.unknown': '操作失败，请重试。',
      'err.loadPrefix': '加载失败：{error}',
    }

    const EN = {
      'nav.label': 'Agent rules',
      'page.title': 'Agent rules',
      'page.lead': 'These rules are injected into the system-prompt index of every built-in DSH agent — subagents included — and agents can query their full text with the agent_rules tool.',
      'page.stats': '{total} rules · {enabled} enabled',

      'toolbar.new': 'New rule',
      'toolbar.refresh': 'Refresh',
      'toolbar.seed': 'Add example rules',
      'toolbar.seeding': 'Adding…',
      'toolbar.limit': 'Limit reached ({max} rules)',

      'state.loading': 'Loading rules…',
      'state.retry': 'Retry',
      'state.emptyTitle': 'No rules yet',
      'state.emptyLead': 'Create a rule, or add the example rules to start quickly.',

      'notice.saved': 'Saved',
      'notice.deleted': 'Deleted',
      'notice.seeded': 'Example rules added',
      'notice.seedNoop': 'Example rules already exist; nothing was added',

      'editor.createTitle': 'New rule',
      'editor.editTitle': 'Edit rule',
      'editor.titleLabel': 'Title',
      'editor.titlePlaceholder': 'e.g. Read a file before editing it',
      'editor.categoryLabel': 'Category',
      'editor.categoryPlaceholder': 'general',
      'editor.categoryHint': 'Optional. Used for grouping, e.g. general / security / coding.',
      'editor.severityLabel': 'Severity',
      'editor.contentLabel': 'Rule text',
      'editor.contentPlaceholder': 'State exactly what must and must not happen in which situations. Multiple paragraphs are fine.',
      'editor.enabledLabel': 'Enabled',
      'editor.required': 'Required',
      'editor.save': 'Save',
      'editor.saving': 'Saving…',
      'editor.cancel': 'Cancel',
      'editor.counter': '{count} / {max} chars',
      'editor.validateTitle': 'Enter a title (1–{max} characters).',
      'editor.validateContent': 'Enter the rule text (1–{max} characters).',
      'editor.validateCategory': 'The category is at most {max} characters.',

      'severity.must': 'Must',
      'severity.should': 'Should',
      'severity.may': 'May',

      'rule.enabledState': 'Enabled',
      'rule.disabledState': 'Disabled',
      'rule.toggleAria': 'Toggle enabled state: {title}',
      'rule.moveUpAria': 'Move up: {title}',
      'rule.moveDownAria': 'Move down: {title}',
      'rule.editAria': 'Edit: {title}',
      'rule.deleteAria': 'Delete: {title}',
      'rule.deleteTitle': 'Delete rule',
      'rule.deleteConfirm': 'Delete “{title}”?',
      'rule.deleteYes': 'Delete',
      'rule.deleteNo': 'Cancel',
      'rule.categoryTitle': 'Category',
      'rule.untitled': '(untitled rule)',
      'rule.listAria': 'Rule list',

      'preview.title': 'Index seen by agents',
      'preview.note': 'This index is injected into every agent system prompt; open it to read exactly what the Host injects.',
      'preview.loading': 'Reading the index…',
      'preview.empty': 'No enabled rules right now.',
      'preview.chars': '{chars} characters',
      'preview.refresh': 'Refresh preview',

      'foot.dataFile': 'Data file',
      'foot.maxRules': 'Up to {max} rules',

      'err.network': 'Cannot reach the service. Check the page connection and retry.',
      'err.networkDetail': 'Cannot reach the service ({error}). Please retry.',
      'err.badResponse': 'The service returned an unreadable response. Refresh and retry.',
      'err.fallbackDetail': 'The action failed: {error}',
      'err.unknown': 'The action failed. Please retry.',
      'err.loadPrefix': 'Loading failed: {error}',
    }

    // ----------------------------------------------------------------- style

    const CSS = [
      '.ar-root{max-width:760px;margin:0 auto;padding:4px 0 40px;box-sizing:border-box;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13px;line-height:20px}',
      '.ar-head{display:flex;flex-direction:column;gap:6px;margin:0 0 18px}',
      '.ar-title-row{display:flex;align-items:center;gap:8px;min-width:0}',
      '.ar-title-icon{display:inline-flex;flex:none;color:var(--dsw-alias-brand-primary)}',
      '.ar-title{margin:0;font-size:20px;line-height:28px;font-weight:600;letter-spacing:-.01em}',
      '.ar-lead{margin:0;max-width:660px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:21px}',
      '.ar-stats{margin-top:2px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',

      '.ar-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 14px}',
      '.ar-toolbar-spacer{flex:1;min-width:8px}',
      '.ar-toolbar-hint{font-size:11px;line-height:17px;color:var(--dsw-alias-state-warn-primary)}',
      '.ar-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:30px;padding:0 12px;box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:1;cursor:pointer;white-space:nowrap}',
      '.ar-btn:hover:not(:disabled){border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}',
      '.ar-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.ar-btn:disabled{opacity:.5;cursor:default}',
      '.ar-btn-primary{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);font-weight:600}',
      '.ar-btn-primary:hover:not(:disabled){background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);opacity:.92}',
      '.ar-btn-ghost{background:transparent;border-color:transparent;color:var(--dsw-alias-label-secondary)}',
      '.ar-btn-ghost:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.ar-btn-danger{color:var(--dsw-alias-state-error-primary)}',
      '.ar-spin{width:12px;height:12px;flex:none;border-radius:50%;border:1.5px solid var(--dsw-alias-border-l2);border-top-color:var(--dsw-alias-brand-primary);animation:ar-spin .8s linear infinite}',
      '@keyframes ar-spin{to{transform:rotate(360deg)}}',

      '.ar-notice{display:flex;align-items:flex-start;gap:8px;flex-wrap:wrap;margin:0 0 14px;padding:9px 12px;border-radius:9px;border:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px}',
      '.ar-notice[data-kind="error"]{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}',
      '.ar-notice[data-kind="ok"]{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}',
      '.ar-notice .ar-btn{height:24px;padding:0 9px;font-size:11px;margin-left:auto}',

      '.ar-state{display:flex;align-items:center;gap:8px;padding:22px 2px;color:var(--dsw-alias-label-secondary);font-size:12.5px;line-height:18px}',
      '.ar-state-error{display:flex;flex-direction:column;align-items:flex-start;gap:10px;padding:16px 18px;border:.5px solid var(--dsw-alias-state-error-primary);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}',
      '.ar-state-error-text{margin:0;font-size:12.5px;line-height:19px;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}',

      '.ar-empty{display:flex;flex-direction:column;align-items:flex-start;gap:7px;padding:24px;border:1px dashed var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);box-sizing:border-box}',
      '.ar-empty-icon{display:flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:10px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary)}',
      '.ar-empty-title{margin:2px 0 0;font-size:14px;line-height:20px;font-weight:600}',
      '.ar-empty-lead{margin:0;max-width:540px;color:var(--dsw-alias-label-secondary);font-size:12.5px;line-height:19px}',
      '.ar-empty-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px}',

      '.ar-editor{margin:0 0 18px;padding:16px;border:.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);box-sizing:border-box}',
      '.ar-editor-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin:0 0 14px}',
      '.ar-editor-title{margin:0;font-size:14px;line-height:20px;font-weight:600}',
      '.ar-editor-hint{font-size:11px;color:var(--dsw-alias-label-secondary)}',
      '.ar-field{display:flex;flex-direction:column;gap:5px;margin:0 0 12px;min-width:0}',
      '.ar-field-row{display:flex;gap:14px;flex-wrap:wrap}',
      '.ar-field-col{flex:1;min-width:170px}',
      '.ar-label{font-size:12px;font-weight:500;line-height:18px;color:var(--dsw-alias-label-primary)}',
      '.ar-label-hint{margin-left:6px;font-weight:400;color:var(--dsw-alias-label-secondary)}',
      '.ar-input,.ar-select,.ar-textarea{width:100%;box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;line-height:18px;padding:0 10px}',
      '.ar-input,.ar-select{height:32px}',
      '.ar-textarea{min-height:132px;max-height:340px;padding:9px 10px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-size:12px;line-height:1.65}',
      '.ar-input:focus-visible,.ar-select:focus-visible,.ar-textarea:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-1px}',
      '.ar-input::placeholder,.ar-textarea::placeholder{color:var(--dsw-alias-label-secondary);opacity:.9}',
      '.ar-input:disabled,.ar-select:disabled,.ar-textarea:disabled{opacity:.6}',
      '.ar-hint{margin:0;font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary)}',
      '.ar-counter{align-self:flex-end;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}',
      '.ar-counter[data-over="true"]{color:var(--dsw-alias-state-error-primary)}',
      '.ar-editor-error{margin:0 0 12px;padding:8px 10px;border-radius:8px;border:.5px solid var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;overflow-wrap:anywhere}',
      '.ar-editor-foot{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:14px;padding-top:12px;border-top:.5px solid var(--dsw-alias-border-l1)}',
      '.ar-editor-foot-spacer{flex:1;min-width:8px}',

      '.ar-switch{display:inline-flex;align-items:center;gap:8px;flex:none;padding:0;border:0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}',
      '.ar-switch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;border-radius:999px}',
      '.ar-switch:disabled{opacity:.5;cursor:default}',
      '.ar-switch-track{display:inline-flex;align-items:center;flex:none;width:34px;height:20px;padding:2px;box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-layer-2);transition:background .15s ease,border-color .15s ease}',
      '.ar-switch[aria-checked="true"] .ar-switch-track{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}',
      '.ar-switch-knob{width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-bg-base);box-shadow:0 0 0 .5px var(--dsw-alias-border-l1);transition:transform .15s ease}',
      '.ar-switch[aria-checked="true"] .ar-switch-knob{transform:translateX(14px)}',

      '.ar-list{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;list-style:none}',
      '.ar-rule{display:flex;align-items:flex-start;gap:12px;flex-wrap:wrap;padding:13px 14px;border:.5px solid var(--dsw-alias-border-l1);border-radius:11px;background:var(--dsw-alias-bg-layer-1);box-sizing:border-box}',
      '.ar-rule[data-enabled="false"]{opacity:.66}',
      '.ar-rule-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:5px}',
      '.ar-rule-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}',
      '.ar-rule-title{margin:0;font-size:13px;line-height:20px;font-weight:600;overflow-wrap:anywhere;user-select:text}',
      '.ar-rule-meta{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary)}',
      '.ar-rule-state{font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary)}',
      '.ar-rule-excerpt{margin:1px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}',
      '.ar-badge{display:inline-flex;align-items:center;flex:none;height:20px;padding:0 8px;border:.5px solid currentColor;border-radius:999px;font-size:11px;line-height:1;font-weight:500;letter-spacing:.02em}',
      '.ar-badge[data-severity="must"]{color:var(--dsw-alias-state-error-primary)}',
      '.ar-badge[data-severity="should"]{color:var(--dsw-alias-state-warn-primary)}',
      '.ar-badge[data-severity="may"]{color:var(--dsw-alias-state-success-primary)}',
      '.ar-cat{display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:5px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-size:10.5px;line-height:1}',
      '.ar-rule-actions{display:flex;align-items:center;gap:2px;flex:none}',
      '.ar-vsep{width:.5px;height:16px;flex:none;background:var(--dsw-alias-border-l1)}',
      '.ar-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;flex:none;padding:0;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}',
      '.ar-icon-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.ar-icon-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.ar-icon-btn:disabled{opacity:.4;cursor:default}',
      '.ar-icon-btn[data-danger="true"]:hover:not(:disabled){color:var(--dsw-alias-state-error-primary)}',
      '.ar-confirm{flex-basis:100%;display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end;margin-top:2px;padding-top:10px;border-top:.5px solid var(--dsw-alias-border-l1)}',
      '.ar-confirm-text{font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary);margin-right:auto;overflow-wrap:anywhere}',

      '.ar-preview{margin:20px 0 0;border:.5px solid var(--dsw-alias-border-l1);border-radius:11px;background:var(--dsw-alias-bg-layer-1);box-sizing:border-box;overflow:hidden}',
      '.ar-preview-head{display:flex;align-items:center;gap:4px;padding-right:8px}',
      '.ar-preview-toggle{display:flex;align-items:center;gap:8px;flex:1;min-width:0;padding:11px 14px;border:0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;line-height:18px;font-weight:600;text-align:left;cursor:pointer}',
      '.ar-preview-toggle:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.ar-preview-toggle:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}',
      '.ar-chevron{display:inline-flex;flex:none;color:var(--dsw-alias-label-secondary);transition:transform .15s ease}',
      '.ar-chevron[data-open="true"]{transform:rotate(90deg)}',
      '.ar-preview-body{display:flex;flex-direction:column;gap:8px;padding:0 14px 14px}',
      '.ar-preview-note{margin:0;font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary)}',
      '.ar-preview-empty{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      '.ar-pre{margin:0;padding:11px 12px;border:.5px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-size:11.5px;line-height:1.65;white-space:pre-wrap;word-break:break-word;max-height:300px;overflow:auto;box-sizing:border-box;user-select:text}',
      '.ar-preview-foot{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary)}',

      '.ar-foot{display:flex;flex-direction:column;gap:3px;margin:22px 0 0;padding-top:12px;border-top:.5px solid var(--dsw-alias-border-l1);font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary)}',
      '.ar-foot-row{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap;min-width:0}',
      '.ar-foot code{font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-size:10.5px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;user-select:text}',

      '@media (max-width:600px){.ar-rule-actions{width:100%;justify-content:flex-end}}',
      '@media (prefers-reduced-motion:reduce){.ar-spin{animation:none}.ar-switch-track,.ar-switch-knob,.ar-chevron{transition:none}}',
    ].join('')

    // --------------------------------------------------------------- helpers

    function identityT(key) {
      return typeof key === 'string' ? key : ''
    }

    function messageOf(value) {
      if (value instanceof Error && typeof value.message === 'string' && value.message !== '') return value.message
      if (typeof value === 'string') return value
      try {
        return String(value)
      } catch {
        return ''
      }
    }

    function positiveInt(value, fallback) {
      return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
    }

    function limitSourceOf(state) {
      return state !== null && typeof state === 'object' && state.limits !== null && typeof state.limits === 'object'
        ? state.limits
        : FALLBACK_LIMITS
    }

    function limitsOf(state) {
      const source = limitSourceOf(state)
      return {
        maxRules: positiveInt(source.maxRules, FALLBACK_LIMITS.maxRules),
        titleMax: positiveInt(source.titleMax, FALLBACK_LIMITS.titleMax),
        contentMax: positiveInt(source.contentMax, FALLBACK_LIMITS.contentMax),
        categoryMax: positiveInt(source.categoryMax, FALLBACK_LIMITS.categoryMax),
      }
    }

    function normalizeSeverity(value) {
      return value === 'must' || value === 'should' || value === 'may' ? value : 'should'
    }

    function normalizeRule(raw, index) {
      const source = raw !== null && typeof raw === 'object' ? raw : {}
      const id = typeof source.id === 'string' ? source.id : ''
      return {
        key: id !== '' ? id + ':' + String(index) : 'index:' + String(index),
        id,
        title: typeof source.title === 'string' ? source.title : '',
        content: typeof source.content === 'string' ? source.content : '',
        category: typeof source.category === 'string' ? source.category : '',
        severity: normalizeSeverity(source.severity),
        enabled: source.enabled === false ? false : true,
        updatedAt: typeof source.updatedAt === 'number' && Number.isFinite(source.updatedAt) ? source.updatedAt : 0,
      }
    }

    function normalizeState(raw) {
      const source = raw !== null && typeof raw === 'object' ? raw : {}
      const rules = Array.isArray(source.rules) ? source.rules.map(normalizeRule) : []
      const count = source.count !== null && typeof source.count === 'object' ? source.count : {}
      const enabledInList = rules.reduce((total, rule) => total + (rule.enabled ? 1 : 0), 0)
      return {
        rules,
        count: {
          total: typeof count.total === 'number' && Number.isFinite(count.total) && count.total >= 0
            ? Math.floor(count.total)
            : rules.length,
          enabled: typeof count.enabled === 'number' && Number.isFinite(count.enabled) && count.enabled >= 0
            ? Math.floor(count.enabled)
            : enabledInList,
        },
        limits: limitsOf({ limits: source.limits }),
        dataFile: typeof source.dataFile === 'string' ? source.dataFile : '',
        updatedAt: typeof source.updatedAt === 'number' && Number.isFinite(source.updatedAt) ? source.updatedAt : 0,
      }
    }

    function excerptOf(rule) {
      const text = rule !== null && typeof rule.content === 'string' ? rule.content.replace(/\s+/gu, ' ').trim() : ''
      if (text === '') return ''
      return text.length > 220 ? text.slice(0, 220) + '…' : text
    }

    // ------------------------------------------------------------ HTTP layer

    function networkError(cause) {
      const error = new Error(messageOf(cause) || 'network error')
      error.network = true
      error.cause = cause
      return error
    }

    function protocolError(detail) {
      const error = new Error(typeof detail === 'string' && detail !== '' ? detail : 'unreadable response')
      error.code = 'BAD_RESPONSE'
      return error
    }

    function payloadError(payload, status) {
      const source = payload !== null && typeof payload === 'object' ? payload : {}
      const message = typeof source.error === 'string' ? source.error : ''
      const error = new Error(message !== '' ? message : 'HTTP ' + String(status))
      error.status = status
      error.code = typeof source.code === 'string' ? source.code : 'HTTP_' + String(status)
      error.server = message !== ''
      return error
    }

    async function readJson(response) {
      let text = ''
      try {
        text = await response.text()
      } catch {
        text = ''
      }
      let payload = null
      if (text !== '') {
        try {
          payload = JSON.parse(text)
        } catch {
          payload = null
        }
      }
      if (!response.ok) throw payloadError(payload, response.status)
      if (payload === null || typeof payload !== 'object') throw protocolError('')
      if (payload.ok !== true) throw payloadError(payload, response.status)
      return payload.data
    }

    async function apiGet(path) {
      let response
      try {
        response = await fetch(API_BASE + path, {
          method: 'GET',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        })
      } catch (cause) {
        throw networkError(cause)
      }
      return readJson(response)
    }

    async function apiPost(path, body) {
      let response
      try {
        response = await fetch(API_BASE + path, {
          method: 'POST',
          credentials: 'same-origin',
          headers: Object.assign({ accept: 'application/json' }, WRITE_HEADER),
          body: JSON.stringify(body === undefined || body === null ? {} : body),
        })
      } catch (cause) {
        throw networkError(cause)
      }
      return readJson(response)
    }

    // ---------------------------------------------------------------- icons

    function iconSvg(size, children) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
      }, children)
    }

    function IconShieldCheck(props) {
      const size = props !== null && props !== undefined && typeof props.size === 'number' ? props.size : 20
      return iconSvg(size, [
        h('path', { key: 'shield', d: 'M12 2.8l7 2.6v5.4c0 4.6-2.9 8.4-7 10.2-4.1-1.8-7-5.6-7-10.2V5.4l7-2.6Z' }),
        h('path', { key: 'check', d: 'M8.6 11.4l2 2 3.6-3.8' }),
      ])
    }

    function IconPlus() {
      return iconSvg(13, [h('path', { key: 'p', d: 'M12 5v14M5 12h14' })])
    }

    function IconRefresh() {
      return iconSvg(13, [
        h('path', { key: 'a', d: 'M19.5 12a7.5 7.5 0 11-2.3-5.4' }),
        h('path', { key: 'b', d: 'M19.5 4.5v4h-4' }),
      ])
    }

    function IconSparkles() {
      return iconSvg(13, [
        h('path', { key: 'a', d: 'M12 3.6l1.7 4.3 4.3 1.7-4.3 1.7L12 15.6l-1.7-4.3-4.3-1.7 4.3-1.7L12 3.6Z' }),
        h('path', { key: 'b', d: 'M18.4 15.4l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z' }),
      ])
    }

    function IconChevronRight() {
      return iconSvg(12, [h('path', { key: 'p', d: 'M9 5l7 7-7 7' })])
    }

    function IconArrowUp() {
      return iconSvg(13, [h('path', { key: 'p', d: 'M12 19V5m0 0l-6 6m6-6l6 6' })])
    }

    function IconArrowDown() {
      return iconSvg(13, [h('path', { key: 'p', d: 'M12 5v14m0 0l6-6m-6 6l-6-6' })])
    }

    function IconPencil() {
      return iconSvg(13, [
        h('path', { key: 'a', d: 'M4.5 19.5l4.2-.9 10-10a2.1 2.1 0 00-3-3l-10 10-.9 4.2Z' }),
        h('path', { key: 'b', d: 'M13.8 6.6l3.6 3.6' }),
      ])
    }

    function IconTrash() {
      return iconSvg(13, [
        h('path', { key: 'a', d: 'M4.5 7h15' }),
        h('path', { key: 'b', d: 'M9.5 7V4.8h5V7' }),
        h('path', { key: 'c', d: 'M6.5 7l.8 12.2h9.4L17.5 7' }),
        h('path', { key: 'd', d: 'M10 10.5v5.5M14 10.5v5.5' }),
      ])
    }

    // ------------------------------------------------------------ components

    /** Accessible switch button (`role="switch"` + `aria-checked`). */
    function SwitchButton(props) {
      const checked = props.checked === true
      const disabled = props.disabled === true
      const label = typeof props.label === 'string' && props.label !== '' ? props.label : null
      return h('button', {
        type: 'button',
        className: 'ar-switch',
        role: 'switch',
        'aria-checked': checked,
        'aria-label': typeof props.ariaLabel === 'string' && props.ariaLabel !== '' ? props.ariaLabel : undefined,
        title: typeof props.title === 'string' && props.title !== '' ? props.title : undefined,
        disabled,
        onClick: typeof props.onChange === 'function' && !disabled ? () => props.onChange(!checked) : undefined,
      },
        h('span', { className: 'ar-switch-track', 'aria-hidden': 'true' },
          h('span', { className: 'ar-switch-knob' })),
        label === null ? null : h('span', { className: 'ar-switch-label' }, label))
    }

    /** Severity badge: must / should / may, colored by state token. */
    function SeverityBadge(props) {
      const severity = normalizeSeverity(props.severity)
      const labelKey = severity === 'must' ? 'severity.must' : severity === 'should' ? 'severity.should' : 'severity.may'
      return h('span', { className: 'ar-badge', 'data-severity': severity }, props.t(labelKey))
    }

    function RuleCard(props) {
      const t = props.t
      const rule = props.rule
      const busy = props.busy === true
      const playable = typeof rule.id === 'string' && rule.id !== ''
      const disabled = busy || !playable
      const title = rule.title !== '' ? rule.title : t('rule.untitled')
      const confirming = playable && props.confirmId === rule.id
      const excerpt = excerptOf(rule)
      const isFirst = props.index === 0
      const isLast = props.index === props.total - 1
      const onToggle = typeof props.onToggle === 'function' ? props.onToggle : null
      const onMove = typeof props.onMove === 'function' ? props.onMove : null
      const onEdit = typeof props.onEdit === 'function' ? props.onEdit : null
      const onRequestDelete = typeof props.onRequestDelete === 'function' ? props.onRequestDelete : null
      return h('li', {
        className: 'ar-rule',
        'data-enabled': rule.enabled ? 'true' : 'false',
      },
        h('div', { className: 'ar-rule-main' },
          h('div', { className: 'ar-rule-top' },
            h(SeverityBadge, { severity: rule.severity, t }),
            h('h3', { className: 'ar-rule-title' }, title)),
          h('div', { className: 'ar-rule-meta' },
            rule.category !== ''
              ? h('span', { className: 'ar-cat', title: t('rule.categoryTitle') + ': ' + rule.category }, rule.category)
              : null,
            h('span', { className: 'ar-rule-state' }, rule.enabled ? t('rule.enabledState') : t('rule.disabledState'))),
          excerpt !== '' ? h('p', { className: 'ar-rule-excerpt' }, excerpt) : null),
        h('div', { className: 'ar-rule-actions' },
          h(SwitchButton, {
            checked: rule.enabled,
            disabled,
            ariaLabel: t('rule.toggleAria', { title }),
            onChange: onToggle === null ? undefined : (next) => onToggle(rule.id, next),
          }),
          h('span', { className: 'ar-vsep', 'aria-hidden': 'true' }),
          h('button', {
            type: 'button',
            className: 'ar-icon-btn',
            disabled: disabled || isFirst,
            title: t('rule.moveUpAria', { title }),
            'aria-label': t('rule.moveUpAria', { title }),
            onClick: onMove === null ? undefined : () => onMove(rule.id, 'up'),
          }, h(IconArrowUp)),
          h('button', {
            type: 'button',
            className: 'ar-icon-btn',
            disabled: disabled || isLast,
            title: t('rule.moveDownAria', { title }),
            'aria-label': t('rule.moveDownAria', { title }),
            onClick: onMove === null ? undefined : () => onMove(rule.id, 'down'),
          }, h(IconArrowDown)),
          h('button', {
            type: 'button',
            className: 'ar-icon-btn',
            disabled,
            title: t('rule.editAria', { title }),
            'aria-label': t('rule.editAria', { title }),
            onClick: onEdit === null ? undefined : () => onEdit(rule),
          }, h(IconPencil)),
          h('button', {
            type: 'button',
            className: 'ar-icon-btn',
            disabled,
            'data-danger': 'true',
            title: t('rule.deleteAria', { title }),
            'aria-label': t('rule.deleteAria', { title }),
            onClick: onRequestDelete === null ? undefined : () => onRequestDelete(rule.id),
          }, h(IconTrash))),
        confirming
          ? h('div', { className: 'ar-confirm', role: 'group', 'aria-label': t('rule.deleteTitle') },
            h('span', { className: 'ar-confirm-text' }, t('rule.deleteConfirm', { title })),
            h('button', {
              type: 'button',
              className: 'ar-btn ar-btn-danger',
              disabled: busy,
              onClick: () => props.onConfirmDelete(rule.id),
            }, t('rule.deleteYes')),
            h('button', {
              type: 'button',
              className: 'ar-btn ar-btn-ghost',
              disabled: busy,
              onClick: () => props.onCancelDelete(),
            }, t('rule.deleteNo')))
          : null)
    }

    /**
     * The Settings section. Gets `t` from the shell when rendered through a slot
     * registration carrying `locale`; falls back to the factory-bound translator.
     */
    function AgentRulesSection(props) {
      const t = typeof props.t === 'function'
        ? props.t
        : typeof boundT === 'function' ? boundT : identityT

      const [state, setState] = React.useState(null)
      const [loadStatus, setLoadStatus] = React.useState('loading')
      const [loadError, setLoadError] = React.useState('')
      const [busy, setBusy] = React.useState('')
      const [notice, setNotice] = React.useState(null)
      const [editor, setEditor] = React.useState(null)
      const [editorError, setEditorError] = React.useState('')
      const [confirmId, setConfirmId] = React.useState('')
      const [previewOpen, setPreviewOpen] = React.useState(false)
      const [preview, setPreview] = React.useState({ status: 'idle', text: '', chars: 0, error: '' })

      const tRef = React.useRef(t)
      tRef.current = t
      const stateRef = React.useRef(state)
      stateRef.current = state
      const editorRef = React.useRef(editor)
      editorRef.current = editor
      const previewOpenRef = React.useRef(previewOpen)
      previewOpenRef.current = previewOpen
      const busyRef = React.useRef('')
      const aliveRef = React.useRef(true)

      function describeError(error) {
        const translate = tRef.current
        if (error !== null && typeof error === 'object') {
          if (error.server === true && typeof error.message === 'string' && error.message !== '') return error.message
          if (error.network === true) {
            const detail = messageOf(error.cause)
            return detail === '' ? translate('err.network') : translate('err.networkDetail', { error: detail })
          }
          if (error.code === 'BAD_RESPONSE') return translate('err.badResponse')
          if (typeof error.message === 'string' && error.message !== '') {
            return translate('err.fallbackDetail', { error: error.message })
          }
        }
        return translate('err.unknown')
      }

      function begin(key) {
        if (busyRef.current !== '') return false
        busyRef.current = key
        setBusy(key)
        return true
      }

      function end() {
        busyRef.current = ''
        if (aliveRef.current) setBusy('')
      }

      function applyState(data) {
        const normalized = normalizeState(data)
        stateRef.current = normalized
        setState(normalized)
        return normalized
      }

      async function load() {
        if (!begin('load')) return
        setLoadError('')
        setNotice(null)
        if (stateRef.current === null) setLoadStatus('loading')
        let loaded = false
        try {
          const data = await apiGet('/state')
          if (!aliveRef.current) return
          applyState(data)
          setLoadStatus('ready')
          loaded = true
        } catch (error) {
          if (!aliveRef.current) return
          const message = describeError(error)
          if (stateRef.current === null) {
            setLoadError(message)
            setLoadStatus('error')
          } else {
            setNotice({ kind: 'error', text: message })
          }
        } finally {
          end()
        }
        // Refresh after `end()`: the preview request must not be skipped because
        // the load operation still held the single busy slot.
        if (loaded && previewOpenRef.current) refreshPreview()
      }

      async function refreshPreview() {
        if (!begin('preview')) return
        setPreview({ status: 'loading', text: '', chars: 0, error: '' })
        try {
          const data = await apiGet('/preview')
          if (!aliveRef.current) return
          const source = data !== null && typeof data === 'object' ? data : {}
          const text = typeof source.text === 'string' ? source.text : ''
          const chars = typeof source.chars === 'number' && Number.isFinite(source.chars) && source.chars >= 0
            ? Math.floor(source.chars)
            : text.length
          setPreview({ status: 'ready', text, chars, error: '' })
        } catch (error) {
          if (!aliveRef.current) return
          setPreview({ status: 'error', text: '', chars: 0, error: describeError(error) })
        } finally {
          end()
        }
      }

      /** Run one write, normalize the returned State, and hand errors to the caller. */
      async function perform(key, work) {
        if (!begin(key)) return { ok: false, skipped: true }
        try {
          const data = await work()
          if (!aliveRef.current) return { ok: false, skipped: true }
          applyState(data)
          return { ok: true, data }
        } catch (error) {
          return { ok: false, error: aliveRef.current ? describeError(error) : '' }
        } finally {
          end()
        }
      }

      function refreshPreviewIfOpen() {
        if (previewOpenRef.current) refreshPreview()
      }

      React.useEffect(() => {
        aliveRef.current = true
        load()
        return () => {
          aliveRef.current = false
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      // Fetch the preview lazily: whenever it is open and has nothing current.
      React.useEffect(() => {
        if (!previewOpen) return
        if (preview.status !== 'idle') return
        if (busy !== '') return
        refreshPreview()
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [previewOpen, preview.status, busy])

      function changeEditor(patch) {
        setEditor((current) => current === null ? current : Object.assign({}, current, patch))
      }

      function editField(patch) {
        if (editorError !== '') setEditorError('')
        changeEditor(patch)
      }

      function openCreate() {
        if (busyRef.current !== '' || stateRef.current === null) return
        setConfirmId('')
        setEditorError('')
        setEditor({
          mode: 'create',
          id: '',
          title: '',
          category: '',
          severity: 'should',
          content: '',
          enabled: true,
        })
      }

      function openEdit(rule) {
        if (busyRef.current !== '') return
        if (rule === null || typeof rule !== 'object' || typeof rule.id !== 'string' || rule.id === '') return
        setConfirmId('')
        setEditorError('')
        setEditor({
          mode: 'edit',
          id: rule.id,
          title: rule.title,
          category: rule.category,
          severity: normalizeSeverity(rule.severity),
          content: rule.content,
          enabled: rule.enabled === true,
        })
      }

      function closeEditor() {
        if (busyRef.current !== '') return
        setEditor(null)
        setEditorError('')
      }

      async function submitEditor(event) {
        if (event !== null && event !== undefined && typeof event.preventDefault === 'function') event.preventDefault()
        const current = editorRef.current
        if (busyRef.current !== '' || current === null) return
        const limits = limitsOf(stateRef.current)
        const title = current.title.trim()
        const content = current.content.trim()
        const category = current.category.trim()
        if (title === '' || title.length > limits.titleMax) {
          setEditorError(t('editor.validateTitle', { max: String(limits.titleMax) }))
          return
        }
        if (content === '' || content.length > limits.contentMax) {
          setEditorError(t('editor.validateContent', { max: String(limits.contentMax) }))
          return
        }
        if (category.length > limits.categoryMax) {
          setEditorError(t('editor.validateCategory', { max: String(limits.categoryMax) }))
          return
        }
        const payload = {
          title,
          content,
          severity: normalizeSeverity(current.severity),
          enabled: current.enabled === true,
        }
        if (category !== '') payload.category = category
        if (current.mode === 'edit') payload.id = current.id
        setEditorError('')
        setNotice(null)
        const result = await perform('save', () => apiPost('/save', payload))
        if (!aliveRef.current || result === undefined || result.skipped === true) return
        if (result.ok === true) {
          setEditor(null)
          setNotice({ kind: 'ok', text: t('notice.saved') })
          refreshPreviewIfOpen()
          return
        }
        if (typeof result.error === 'string' && result.error !== '') setEditorError(result.error)
      }

      async function toggleRule(id, enabled) {
        if (busyRef.current !== '' || typeof id !== 'string' || id === '') return
        setNotice(null)
        const result = await perform('toggle', () => apiPost('/set-enabled', { id, enabled: enabled === true }))
        if (!aliveRef.current || result === undefined || result.skipped === true) return
        if (result.ok === true) refreshPreviewIfOpen()
        else if (typeof result.error === 'string' && result.error !== '') setNotice({ kind: 'error', text: result.error })
      }

      async function moveRule(id, direction) {
        if (busyRef.current !== '' || typeof id !== 'string' || id === '') return
        const step = direction === 'up' ? 'up' : 'down'
        setNotice(null)
        const result = await perform('move', () => apiPost('/move', { id, direction: step }))
        if (!aliveRef.current || result === undefined || result.skipped === true) return
        if (result.ok === true) refreshPreviewIfOpen()
        else if (typeof result.error === 'string' && result.error !== '') setNotice({ kind: 'error', text: result.error })
      }

      async function seedRules() {
        if (busyRef.current !== '') return
        setNotice(null)
        const result = await perform('seed', () => apiPost('/seed', {}))
        if (!aliveRef.current || result === undefined || result.skipped === true) return
        if (result.ok === true) {
          const added = result.data !== null && typeof result.data === 'object' && typeof result.data.added === 'number'
            ? result.data.added
            : 0
          setNotice({ kind: 'ok', text: added > 0 ? t('notice.seeded') : t('notice.seedNoop') })
          refreshPreviewIfOpen()
        } else if (typeof result.error === 'string' && result.error !== '') {
          setNotice({ kind: 'error', text: result.error })
        }
      }

      function requestDelete(id) {
        if (busyRef.current !== '' || typeof id !== 'string' || id === '') return
        setConfirmId(id)
      }

      function cancelDelete() {
        if (busyRef.current !== '') return
        setConfirmId('')
      }

      async function confirmDelete(id) {
        if (busyRef.current !== '' || typeof id !== 'string' || id === '') return
        setNotice(null)
        const result = await perform('delete', () => apiPost('/delete', { id }))
        if (!aliveRef.current || result === undefined || result.skipped === true) return
        if (result.ok === true) {
          setConfirmId('')
          const active = editorRef.current
          if (active !== null && active.mode === 'edit' && active.id === id) setEditor(null)
          setNotice({ kind: 'ok', text: t('notice.deleted') })
          refreshPreviewIfOpen()
        } else if (typeof result.error === 'string' && result.error !== '') {
          setNotice({ kind: 'error', text: result.error })
        }
      }

      function togglePreview() {
        const next = !previewOpenRef.current
        setPreviewOpen(next)
        if (next) setPreview({ status: 'idle', text: '', chars: 0, error: '' })
      }

      // ------------------------------------------------------------- render

      const anyBusy = busy !== ''
      const limits = limitsOf(stateRef.current)
      const rules = state !== null ? state.rules : []
      const total = state !== null ? state.count.total : 0
      const enabledCount = state !== null ? state.count.enabled : 0
      const dataReady = state !== null
      const atLimit = total >= limits.maxRules
      const saving = busy === 'save'

      const header = h('div', { className: 'ar-head' },
        h('div', { className: 'ar-title-row' },
          h('span', { className: 'ar-title-icon' }, h(IconShieldCheck, { size: 20 })),
          h('h2', { className: 'ar-title' }, t('page.title'))),
        h('p', { className: 'ar-lead' }, t('page.lead')),
        state !== null
          ? h('div', { className: 'ar-stats' }, t('page.stats', { total: String(total), enabled: String(enabledCount) }))
          : null)

      const toolbar = h('div', { className: 'ar-toolbar', role: 'toolbar', 'aria-label': t('page.title') },
        h('button', {
          type: 'button',
          className: 'ar-btn ar-btn-primary',
          onClick: openCreate,
          disabled: anyBusy || !dataReady || atLimit,
          title: atLimit ? t('toolbar.limit', { max: String(limits.maxRules) }) : undefined,
        }, h(IconPlus), h('span', null, t('toolbar.new'))),
        h('button', {
          type: 'button',
          className: 'ar-btn',
          onClick: () => { load() },
          disabled: anyBusy,
        }, busy === 'load' ? h('span', { className: 'ar-spin' }) : h(IconRefresh), h('span', null, t('toolbar.refresh'))),
        h('button', {
          type: 'button',
          className: rules.length === 0 ? 'ar-btn ar-btn-primary' : 'ar-btn',
          onClick: seedRules,
          disabled: anyBusy || !dataReady || atLimit,
        }, busy === 'seed' ? h('span', { className: 'ar-spin' }) : h(IconSparkles),
          h('span', null, busy === 'seed' ? t('toolbar.seeding') : t('toolbar.seed'))),
        h('span', { className: 'ar-toolbar-spacer' }),
        atLimit ? h('span', { className: 'ar-toolbar-hint' }, t('toolbar.limit', { max: String(limits.maxRules) })) : null)

      const noticeView = notice !== null
        ? h('div', {
          className: 'ar-notice',
          'data-kind': notice.kind,
          role: notice.kind === 'error' ? 'alert' : 'status',
        }, notice.text)
        : null

      let editorView = null
      if (editor !== null) {
        const titleOver = editor.title.length > limits.titleMax
        const contentOver = editor.content.length > limits.contentMax
        editorView = h('form', {
          className: 'ar-editor',
          onSubmit: submitEditor,
          noValidate: true,
          'aria-label': t(editor.mode === 'edit' ? 'editor.editTitle' : 'editor.createTitle'),
        },
          h('div', { className: 'ar-editor-head' },
            h('h3', { className: 'ar-editor-title' }, t(editor.mode === 'edit' ? 'editor.editTitle' : 'editor.createTitle')),
            h('span', { className: 'ar-editor-hint' }, t('editor.required'))),
          h('div', { className: 'ar-field' },
            h('label', { className: 'ar-label', htmlFor: 'ar-rule-title' },
              t('editor.titleLabel'),
              h('span', { className: 'ar-label-hint' }, t('editor.required'))),
            h('input', {
              id: 'ar-rule-title',
              className: 'ar-input',
              type: 'text',
              value: editor.title,
              placeholder: t('editor.titlePlaceholder'),
              maxLength: limits.titleMax,
              autoFocus: true,
              spellCheck: false,
              disabled: saving,
              onChange: (event) => editField({ title: event.target.value }),
            }),
            h('span', { className: 'ar-counter', 'data-over': titleOver ? 'true' : 'false' },
              t('editor.counter', { count: String(editor.title.length), max: String(limits.titleMax) }))),
          h('div', { className: 'ar-field-row' },
            h('div', { className: 'ar-field ar-field-col' },
              h('label', { className: 'ar-label', htmlFor: 'ar-rule-category' }, t('editor.categoryLabel')),
              h('input', {
                id: 'ar-rule-category',
                className: 'ar-input',
                type: 'text',
                value: editor.category,
                placeholder: t('editor.categoryPlaceholder'),
                list: 'ar-category-options',
                maxLength: limits.categoryMax,
                spellCheck: false,
                disabled: saving,
                onChange: (event) => editField({ category: event.target.value }),
              }),
              h('datalist', { id: 'ar-category-options' },
                CATEGORY_SUGGESTIONS.map((name) => h('option', { key: name, value: name }))),
              h('p', { className: 'ar-hint' }, t('editor.categoryHint'))),
            h('div', { className: 'ar-field ar-field-col' },
              h('label', { className: 'ar-label', htmlFor: 'ar-rule-severity' }, t('editor.severityLabel')),
              h('select', {
                id: 'ar-rule-severity',
                className: 'ar-select',
                value: editor.severity,
                disabled: saving,
                onChange: (event) => editField({ severity: normalizeSeverity(event.target.value) }),
              }, SEVERITIES.map((value) => h('option', { key: value, value },
                t(value === 'must' ? 'severity.must' : value === 'should' ? 'severity.should' : 'severity.may')))))),
          h('div', { className: 'ar-field' },
            h('label', { className: 'ar-label', htmlFor: 'ar-rule-content' },
              t('editor.contentLabel'),
              h('span', { className: 'ar-label-hint' }, t('editor.required'))),
            h('textarea', {
              id: 'ar-rule-content',
              className: 'ar-textarea',
              value: editor.content,
              placeholder: t('editor.contentPlaceholder'),
              maxLength: limits.contentMax,
              spellCheck: false,
              disabled: saving,
              onChange: (event) => editField({ content: event.target.value }),
            }),
            h('span', { className: 'ar-counter', 'data-over': contentOver ? 'true' : 'false' },
              t('editor.counter', { count: String(editor.content.length), max: String(limits.contentMax) }))),
          h('div', { className: 'ar-field' },
            h('span', { className: 'ar-label' }, t('editor.enabledLabel')),
            h(SwitchButton, {
              checked: editor.enabled === true,
              disabled: saving,
              label: editor.enabled === true ? t('rule.enabledState') : t('rule.disabledState'),
              onChange: (next) => editField({ enabled: next }),
            })),
          editorError !== '' ? h('div', { className: 'ar-editor-error', role: 'alert' }, editorError) : null,
          h('div', { className: 'ar-editor-foot' },
            h('button', { type: 'submit', className: 'ar-btn ar-btn-primary', disabled: anyBusy },
              saving ? h('span', { className: 'ar-spin' }) : null,
              h('span', null, saving ? t('editor.saving') : t('editor.save'))),
            h('button', {
              type: 'button',
              className: 'ar-btn ar-btn-ghost',
              onClick: closeEditor,
              disabled: anyBusy,
            }, t('editor.cancel')),
            h('span', { className: 'ar-editor-foot-spacer' })))
      }

      let bodyView = null
      if (state === null) {
        if (loadStatus === 'error') {
          bodyView = h('div', { className: 'ar-state-error', role: 'alert' },
            h('p', { className: 'ar-state-error-text' }, t('err.loadPrefix', { error: loadError })),
            h('button', {
              type: 'button',
              className: 'ar-btn',
              onClick: () => { load() },
              disabled: anyBusy,
            }, h(IconRefresh), h('span', null, t('state.retry'))))
        } else {
          bodyView = h('div', { className: 'ar-state' },
            h('span', { className: 'ar-spin' }),
            h('span', null, t('state.loading')))
        }
      } else if (rules.length === 0) {
        bodyView = h('div', { className: 'ar-empty' },
          h('span', { className: 'ar-empty-icon' }, h(IconShieldCheck, { size: 20 })),
          h('h3', { className: 'ar-empty-title' }, t('state.emptyTitle')),
          h('p', { className: 'ar-empty-lead' }, t('state.emptyLead')),
          h('div', { className: 'ar-empty-actions' },
            h('button', { type: 'button', className: 'ar-btn ar-btn-primary', onClick: openCreate, disabled: anyBusy },
              h(IconPlus), h('span', null, t('toolbar.new'))),
            h('button', { type: 'button', className: 'ar-btn', onClick: seedRules, disabled: anyBusy },
              busy === 'seed' ? h('span', { className: 'ar-spin' }) : h(IconSparkles),
              h('span', null, t('toolbar.seed')))))
      } else {
        bodyView = h('ul', { className: 'ar-list', 'aria-label': t('rule.listAria') },
          rules.map((rule, index) => h(RuleCard, {
            key: rule.key,
            rule,
            index,
            total: rules.length,
            busy: anyBusy,
            confirmId,
            t,
            onToggle: toggleRule,
            onMove: moveRule,
            onEdit: openEdit,
            onRequestDelete: requestDelete,
            onConfirmDelete: confirmDelete,
            onCancelDelete: cancelDelete,
          })))
      }

      let previewBody = null
      if (previewOpen) {
        if (preview.status === 'idle' || preview.status === 'loading') {
          previewBody = h('div', { className: 'ar-state' },
            h('span', { className: 'ar-spin' }),
            h('span', null, t('preview.loading')))
        } else if (preview.status === 'error') {
          previewBody = h('div', { className: 'ar-notice', 'data-kind': 'error', role: 'alert' },
            preview.error,
            h('button', {
              type: 'button',
              className: 'ar-btn ar-btn-ghost',
              onClick: () => { refreshPreview() },
              disabled: anyBusy,
            }, t('state.retry')))
        } else if (preview.text === '') {
          previewBody = h('p', { className: 'ar-preview-empty' }, t('preview.empty'))
        } else {
          previewBody = h(React.Fragment, null,
            h('pre', { className: 'ar-pre' }, preview.text),
            h('div', { className: 'ar-preview-foot' },
              h('span', null, t('preview.chars', { chars: String(preview.chars) }))))
        }
      }

      const previewView = h('section', { className: 'ar-preview' },
        h('div', { className: 'ar-preview-head' },
          h('button', {
            type: 'button',
            className: 'ar-preview-toggle',
            'aria-expanded': previewOpen,
            'aria-controls': 'ar-preview-panel',
            onClick: togglePreview,
          },
            h('span', { className: 'ar-chevron', 'data-open': previewOpen ? 'true' : 'false' }, h(IconChevronRight)),
            h('span', null, t('preview.title'))),
          previewOpen
            ? h('button', {
              type: 'button',
              className: 'ar-icon-btn',
              'aria-label': t('preview.refresh'),
              title: t('preview.refresh'),
              disabled: anyBusy,
              onClick: () => { refreshPreview() },
            }, h(IconRefresh))
            : null),
        previewOpen
          ? h('div', { className: 'ar-preview-body', id: 'ar-preview-panel' },
            h('p', { className: 'ar-preview-note' }, t('preview.note')),
            previewBody)
          : null)

      const footView = h('div', { className: 'ar-foot' },
        state !== null && state.dataFile !== ''
          ? h('div', { className: 'ar-foot-row' },
            h('span', null, t('foot.dataFile')),
            h('code', null, state.dataFile))
          : null,
        h('div', { className: 'ar-foot-row' },
          h('span', null, t('foot.maxRules', { max: String(limits.maxRules) }))))

      return h('div', {
        className: 'ar-root',
        role: 'region',
        'aria-label': t('page.title'),
        'aria-busy': anyBusy,
      },
        h('style', null, CSS),
        header,
        toolbar,
        noticeView,
        editorView,
        bodyView,
        previewView,
        footView)
    }

    // ----------------------------------------------------------------- apply

    function apply(ctx) {
      const attempt = (label, run) => {
        try {
          return run()
        } catch (error) {
          try {
            console.error('[agent-rules] ' + label + ': ' + String(error !== null && error !== undefined && error.message !== undefined ? error.message : error))
          } catch {
            // Diagnostics must never break registration.
          }
          return undefined
        }
      }

      attempt('locale', () => ctx.effect(
        () => ctx.locale.register(NS, { zh: ZH, en: EN }),
        'agent-rules: locale',
      ))

      boundT = attempt('locale-bind', () => ctx.locale.bind(NS)) || null

      attempt('settings-section', () => ctx.effect(
        () => ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: SECTION_ID,
          order: 30,
          label: () => (typeof boundT === 'function' ? boundT('nav.label') : 'Agent rules'),
          locale: NS,
        }, AgentRulesSection)),
        'agent-rules: settings section',
      ))
    }

    return {
      inject: ['slots', 'locale'],
      apply,
    }
  },
})
