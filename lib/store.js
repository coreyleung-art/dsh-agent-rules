/**
 * agent-rules — durable rule store.
 *
 * One `rules.json` per profile under `<profile dir>/agent-rules/`:
 *  - reads always come from disk (cheap for this data size and keeps every
 *    consumer — tool, system-prompt index, Settings page — on one truth),
 *  - writes are serialized through one in-process queue and published with a
 *    temp-file + rename replacement, keeping the previous revision as `.bak`,
 *  - the module keeps one store instance per data directory so repeated
 *    `apply()` calls in one process share readers and the write queue.
 *
 * The store owns normalization and limits; callers only deal with
 * `RulesError` (code + user-facing message).
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSeedRules } from './seed.js'
import {
  LIMITS,
  RulesError,
  createRule,
  normalizeDocument,
  normalizeRuleInput,
  previewText,
  updateRule,
} from './rules.js'

const STORE_CACHE = new Map()

const log = (...args) => {
  try {
    console.warn('[agent-rules]', ...args)
  } catch {
    // Logging must never break a tool call or a prompt assembly.
  }
}

/**
 * Resolve the per-profile data directory.
 * Order: explicit config override → profileContext.dir → DSH_PROFILE_DIR →
 * the default desktop profile path.
 * @param {object | undefined} ctx Cordis context (may be a test fake)
 * @param {string | undefined} override
 * @returns {string}
 */
export function resolveDataDir(ctx, override) {
  if (typeof override === 'string' && override.trim() !== '') {
    return path.resolve(override.trim())
  }
  let profileDir
  try {
    const profile = ctx !== undefined && ctx !== null && typeof ctx.get === 'function' ? ctx.get('profileContext') : undefined
    if (profile !== null && profile !== undefined && typeof profile.dir === 'string' && profile.dir !== '') {
      profileDir = profile.dir
    }
  } catch {
    profileDir = undefined
  }
  if (profileDir === undefined || profileDir === '') {
    const fromEnv = process.env.DSH_PROFILE_DIR
    profileDir = typeof fromEnv === 'string' && fromEnv !== ''
      ? fromEnv
      : path.join(os.homedir(), '.dsh', 'profiles', 'desktop')
  }
  return path.join(profileDir, 'agent-rules')
}

/** Deep clone plain data. */
function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

/** Empty document. */
function emptyDocument() {
  return { schemaVersion: 1, updatedAt: 0, rules: [] }
}

/** One profile's rule document. */
export class RulesStore {
  /**
   * @param {{ dataDir: string, maxRules?: number }} options
   */
  constructor(options) {
    if (options === null || typeof options !== 'object' || typeof options.dataDir !== 'string' || options.dataDir === '') {
      throw new TypeError('RulesStore requires a dataDir')
    }
    this.dataDir = options.dataDir
    this.file = path.join(this.dataDir, 'rules.json')
    this.backupFile = this.file + '.bak'
    this.maxRules = Number.isInteger(options.maxRules) && options.maxRules > 0 ? options.maxRules : LIMITS.maxRules
    this.queue = Promise.resolve()
    this.ensured = false
    /** Parsed-document cache keyed by the file's stat, so prompt assembly and
     * the tool do not re-read the file on every model step. Invalidated by
     * persist() and by any external write (different mtime/size). */
    this.cache = null
  }

  /**
   * Create the data directory on first use. The memoized flag is revalidated
   * against the filesystem, because the directory can disappear between uses
   * (manual cleanup, profile restore); a stale `ensured` would otherwise turn
   * every later write into an ENOENT.
   */
  ensure() {
    if (this.ensured) {
      if (existsSync(this.dataDir)) return
      this.ensured = false
    }
    try {
      mkdirSync(this.dataDir, { recursive: true })
    } catch (error) {
      throw new RulesError('INTERNAL', '无法创建规则数据目录：' + messageOf(error))
    }
    this.ensured = true
  }

  /**
   * Read and normalize the document. A missing file is an empty library; a
   * corrupt file is an explicit error naming the backup path.
   * The returned document is the store's cached instance: callers that need a
   * detached copy must use snapshot().
   * @returns {{ schemaVersion: number, updatedAt: number, rules: object[] }}
   */
  readDoc() {
    this.ensure()
    let stat
    try {
      stat = statSync(this.file)
    } catch (error) {
      if (error !== null && error !== undefined && error.code === 'ENOENT') {
        this.cache = null
        return emptyDocument()
      }
      throw new RulesError('INTERNAL', '无法读取规则文件：' + messageOf(error))
    }
    if (this.cache !== null && this.cache.mtimeMs === stat.mtimeMs && this.cache.size === stat.size) {
      return this.cache.document
    }
    let raw
    try {
      raw = readFileSync(this.file, 'utf8')
    } catch (error) {
      throw new RulesError('INTERNAL', '无法读取规则文件：' + messageOf(error))
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch (error) {
      throw new RulesError(
        'INTERNAL',
        '规则文件损坏（JSON 解析失败）：' + this.file + '；可从备份 ' + this.backupFile + ' 恢复',
      )
    }
    const document = normalizeDocument(parsed)
    const stats = document.loadStats
    if (stats !== undefined && stats.invalid > 0) {
      log('dropped ' + String(stats.invalid) + ' invalid rule record(s) while loading ' + this.file)
    }
    if (stats !== undefined && stats.overflow > 0) {
      log('rule file has more than ' + String(this.maxRules) + ' rules; loaded the first ' + String(this.maxRules) + ' and ignored ' + String(stats.overflow))
    }
    this.cache = { mtimeMs: stat.mtimeMs, size: stat.size, document }
    return document
  }

  /** A detached copy safe to hand to the HTTP layer. */
  snapshot() {
    return clone(this.readDoc())
  }

  /** The HTTP `State` payload. */
  state() {
    const document = this.snapshot()
    return {
      rules: document.rules,
      updatedAt: document.updatedAt,
      count: {
        total: document.rules.length,
        enabled: document.rules.filter((rule) => rule.enabled === true).length,
      },
      dataFile: this.file,
      limits: {
        maxRules: this.maxRules,
        titleMax: LIMITS.title,
        contentMax: LIMITS.content,
        categoryMax: LIMITS.category,
      },
    }
  }

  /** Atomically publish one document, keeping the previous revision as `.bak`. */
  persist(document) {
    this.ensure()
    const payload = JSON.stringify(document, null, 2) + '\n'
    const tempFile = this.file + '.tmp-' + String(process.pid)
    try {
      if (existsSync(this.file)) {
        try {
          copyFileSync(this.file, this.backupFile)
        } catch {
          // A missing backup is not fatal.
        }
      }
      writeFileSync(tempFile, payload, 'utf8')
      renameSync(tempFile, this.file)
    } catch (error) {
      // The directory can be removed between ensure() and the write; retry once
      // after recreating it instead of failing the user's save.
      if (error !== null && error !== undefined && error.code === 'ENOENT') {
        try {
          this.ensured = false
          this.ensure()
          writeFileSync(tempFile, payload, 'utf8')
          renameSync(tempFile, this.file)
        } catch (retryError) {
          throw new RulesError('INTERNAL', '保存规则文件失败：' + messageOf(retryError))
        }
      } else {
        try {
          if (existsSync(tempFile)) renameSync(tempFile, tempFile + '.failed')
        } catch {
          // Best effort cleanup only.
        }
        throw new RulesError('INTERNAL', '保存规则文件失败：' + messageOf(error))
      }
    }
    try {
      const stat = statSync(this.file)
      this.cache = { mtimeMs: stat.mtimeMs, size: stat.size, document }
    } catch {
      this.cache = null
    }
  }

  /**
   * Serialized read-modify-write. The mutator receives a mutable document and
   * returns extra fields merged into the operation result.
   * @template T
   * @param {(document: object) => T} mutator
   * @returns {Promise<{ document: object } & T>}
   */
  mutate(mutator) {
    const operation = () => {
      const document = this.readDoc()
      try {
        const result = mutator(document) ?? {}
        document.schemaVersion = 1
        document.updatedAt = Date.now()
        this.persist(document)
        return { document, ...(typeof result === 'object' ? result : {}) }
      } catch (error) {
        // The in-memory document was mutated by the mutator, but the write did
        // not land: drop the cache so the next read serves the on-disk truth.
        this.cache = null
        throw error
      }
    }
    const run = this.queue.then(operation, operation)
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * Create or update one rule.
   * @param {{ id?: string } & Record<string, unknown>} input
   * @returns {Promise<{ document: object, ruleId: string }>}
   */
  async save(input) {
    const fields = normalizeRuleInput(input)
    const inputId = input !== null && typeof input === 'object' ? input.id : undefined
    if (inputId !== undefined && (typeof inputId !== 'string' || inputId.trim() === '')) {
      throw new RulesError('VALIDATION', 'id 必须是非空字符串。')
    }
    return this.mutate((document) => {
      if (typeof inputId === 'string') {
        const id = inputId.trim().toLowerCase()
        const index = document.rules.findIndex((rule) => rule.id === id)
        if (index === -1) throw new RulesError('NOT_FOUND', '没有找到要更新的规则：' + id)
        document.rules[index] = updateRule(document.rules[index], fields)
        return { ruleId: id }
      }
      if (document.rules.length >= this.maxRules) {
        throw new RulesError('LIMIT', '规则数量已达上限（' + String(this.maxRules) + ' 条），请先删除不用的规则。')
      }
      const rule = createRule(fields)
      document.rules.push(rule)
      return { ruleId: rule.id }
    })
  }

  /** Delete one rule. */
  async remove(id) {
    const target = typeof id === 'string' ? id.trim().toLowerCase() : ''
    return this.mutate((document) => {
      const index = document.rules.findIndex((rule) => rule.id === target)
      if (index === -1) throw new RulesError('NOT_FOUND', '没有找到要删除的规则：' + (target === '' ? '(empty id)' : target))
      document.rules.splice(index, 1)
      return {}
    })
  }

  /** Enable or disable one rule. */
  async setEnabled(id, enabled) {
    if (typeof enabled !== 'boolean') {
      throw new RulesError('VALIDATION', 'enabled 必须是布尔值。')
    }
    const target = typeof id === 'string' ? id.trim().toLowerCase() : ''
    return this.mutate((document) => {
      const rule = document.rules.find((candidate) => candidate.id === target)
      if (rule === undefined) throw new RulesError('NOT_FOUND', '没有找到规则：' + (target === '' ? '(empty id)' : target))
      rule.enabled = enabled
      rule.updatedAt = Date.now()
      return {}
    })
  }

  /** Move one rule one position up or down; edges are no-ops. */
  async move(id, direction) {
    const target = typeof id === 'string' ? id.trim().toLowerCase() : ''
    const step = direction === 'up' ? -1 : direction === 'down' ? 1 : 0
    if (step === 0) throw new RulesError('VALIDATION', 'direction 必须是 "up" 或 "down"。')
    return this.mutate((document) => {
      const index = document.rules.findIndex((rule) => rule.id === target)
      if (index === -1) throw new RulesError('NOT_FOUND', '没有找到规则：' + (target === '' ? '(empty id)' : target))
      const next = index + step
      if (next < 0 || next >= document.rules.length) return {}
      const [rule] = document.rules.splice(index, 1)
      document.rules.splice(next, 0, rule)
      return {}
    })
  }

  /**
   * Add the built-in examples that are not present yet (idempotent by title).
   * @returns {Promise<{ document: object, added: number, skipped: number }>}
   */
  async seed() {
    const examples = createSeedRules()
    return this.mutate((document) => {
      const titles = new Set(document.rules.map((rule) => String(rule.title).trim().toLowerCase()))
      let added = 0
      let skipped = 0
      for (const example of examples) {
        if (document.rules.length >= this.maxRules) {
          skipped += 1
          continue
        }
        if (titles.has(example.title.toLowerCase())) {
          skipped += 1
          continue
        }
        document.rules.push({ ...example })
        titles.add(example.title.toLowerCase())
        added += 1
      }
      return { added, skipped }
    })
  }

  /** The exact index text injected into every agent's system prompt. */
  preview() {
    return previewText(this.snapshot().rules)
  }
}

/** Render any thrown value without trusting its string coercion. */
function messageOf(error) {
  if (error instanceof Error && typeof error.message === 'string' && error.message !== '') return error.message
  try {
    return String(error)
  } catch {
    return 'unknown error'
  }
}

/**
 * One store per resolved data directory (module-level cache, survives HMR of
 * a single consumer within the same module instance).
 * @param {object | undefined} ctx
 * @param {{ dataDir?: string, maxRules?: number }} [config]
 * @returns {RulesStore}
 */
export function getStore(ctx, config) {
  const settings = config !== null && typeof config === 'object' ? config : {}
  const dataDir = resolveDataDir(ctx, settings.dataDir)
  let store = STORE_CACHE.get(dataDir)
  if (store === undefined) {
    store = new RulesStore({ dataDir, maxRules: settings.maxRules })
    STORE_CACHE.set(dataDir, store)
  }
  return store
}

export { log as storeLog }
