/**
 * Example rules offered by the Settings page's 「添加示例规则」 action.
 *
 * Seeding is additive and idempotent: a rule whose title already exists is
 * never duplicated, and user-edited examples are left untouched.
 */

/** @returns {Array<{ id: string, title: string, content: string, category: string, severity: string, enabled: boolean }>} */
export function createSeedRules(now = Date.now()) {
  const stamp = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  const make = (id, title, content, category, severity) => ({
    id,
    title,
    content,
    category,
    severity,
    enabled: true,
    createdAt: stamp,
    updatedAt: stamp,
  })
  return [
    make(
      'rule-seed-read-before-write',
      '修改前先读，改完必验证',
      '修改任何文件之前先完整读取目标文件；只做任务要求的改动，不做无关重构或格式化。\n每次修改后运行与该改动最相关的检查（测试、语法检查、构建或最小复现），并在报告中写明验证了什么、结果如何。',
      'coding',
      'must',
    ),
    make(
      'rule-seed-query-rules-first',
      '开工前先查统一规则',
      '开始任何任务前，先阅读系统提示中的统一规则索引，并调用 agent_rules 工具查看完整规则；任务步骤变化或涉及写文件、删除、提交、发布等动作前，再核对一次相关规则。',
      'workflow',
      'must',
    ),
    make(
      'rule-seed-no-secrets',
      '不写入密钥与凭证',
      '不要把口令、令牌、私钥、Cookie 或任何凭证写进文件、日志、规则、提交历史或聊天记录；需要引用时使用环境变量或密钥管理服务，并在输出中脱敏。',
      'security',
      'must',
    ),
    make(
      'rule-seed-confirm-destructive',
      '破坏性操作先确认',
      '删除文件、覆盖历史、强制推送、重置数据、对外发布等不可逆操作，执行前必须向用户确认影响范围与回滚方式；用户没有明确授权时不要代为决定。',
      'workflow',
      'must',
    ),
    make(
      'rule-seed-report-honestly',
      '如实报告结果与限制',
      '报告以实际证据为准：只声明真正运行过并通过的检查；未验证的部分、环境限制和已知风险要明确写出，不把"应该可用"表述为"已验证"。',
      'communication',
      'should',
    ),
    make(
      'rule-seed-ask-when-unclear',
      '需求不清时先问',
      '目标、范围或验收标准含糊且会影响产物时，先提出具体问题或给出可检查的假设，再继续执行；不要用猜测填补关键信息。',
      'communication',
      'should',
    ),
    make(
      'rule-seed-follow-existing-patterns',
      '沿用仓库既有做法',
      '新增代码或文档前，先找仓库中同类实现与约定（命名、目录、错误处理、测试方式）并沿用；引入新模式时要说明理由。',
      'general',
      'may',
    ),
  ]
}
