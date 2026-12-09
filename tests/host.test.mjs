/**
 * Host-half tests for dsh-agent-rules.
 *
 * These run without the Harness: the store, rule model, HTTP handler, and tool
 * definition are plain modules. Run with:
 *   node --test agent-rules/tests/
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  SEVERITIES,
  RulesError,
  digestText,
  normalizeDocument,
  normalizeRuleInput,
  previewText,
  summaryOf,
  toolGetText,
  toolListText,
  toolSearchText,
} from '../lib/rules.js'
import { RulesStore, resolveDataDir } from '../lib/store.js'
import { createHost, handleRequest } from '../lib/http.js'
import { buildToolDefinition } from '../lib/tool.js'

/** A temp data dir cleaned up with the test. */
function tempStore(t, options = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-rules-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return new RulesStore({ dataDir: dir, ...options })
}

/** JSON-over-HTTP helper against a locally started handler. */
function request(server, method, requestPath, options = {}) {
  const body = options.rawBody !== undefined
    ? options.rawBody
    : options.body === undefined ? undefined : JSON.stringify(options.body)
  const headers = { ...(options.headers ?? {}) }
  if (body !== undefined && options.omitContentType !== true) {
    headers['content-type'] = options.contentType ?? 'application/json'
  }
  if (body !== undefined) {
    headers['content-length'] = String(Buffer.byteLength(body))
  }
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: server.address().port, method, path: requestPath, headers },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json
          try {
            json = text === '' ? undefined : JSON.parse(text)
          } catch {
            json = undefined
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json })
        })
      },
    )
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

/** Start the real HTTP handler on an ephemeral loopback port. */
function startServer(t, store) {
  const server = http.createServer((req, res) => {
    handleRequest(store, req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      t.after(() => new Promise((done) => server.close(done)))
      resolve(server)
    })
  })
}

/* ------------------------------------------------------------------ model */

test('normalizeRuleInput fills defaults and trims', () => {
  const fields = normalizeRuleInput({ title: '  先读  后改  ', content: '  读文件\n再改  ', severity: 'must' })
  assert.equal(fields.title, '先读 后改')
  assert.equal(fields.content, '读文件\n再改')
  assert.equal(fields.category, 'general')
  assert.equal(fields.enabled, true)
})

test('normalizeRuleInput rejects invalid fields with VALIDATION', () => {
  const cases = [
    [null, /JSON 对象/],
    [{ title: '', content: 'x', severity: 'must' }, /标题不能为空/],
    [{ title: 'x'.repeat(121), content: 'x', severity: 'must' }, /标题过长/],
    [{ title: 't', content: '   ', severity: 'must' }, /正文不能为空/],
    [{ title: 't', content: 'x'.repeat(8001), severity: 'must' }, /正文过长/],
    [{ title: 't', content: 'x', severity: 'sometimes' }, /严重级别/],
    [{ title: 't', content: 'x', severity: 'must', category: 'c'.repeat(41) }, /分类过长/],
    [{ title: 't', content: 'x', severity: 'must', enabled: 'yes' }, /enabled 必须是布尔值/],
  ]
  for (const [input, pattern] of cases) {
    assert.throws(() => normalizeRuleInput(input), (error) => {
      assert.ok(error instanceof RulesError)
      assert.equal(error.code, 'VALIDATION')
      assert.match(error.message, pattern)
      return true
    })
  }
})

test('normalizeRuleInput normalizes CRLF, strips invisible characters and keeps category free-form', () => {
  const fields = normalizeRuleInput({
    title: 'T',
    content: 'line1\r\nline2\rline3\u0000\u200b\ufeff',
    severity: 'must',
    category: '安全/合规',
    enabled: false,
  })
  assert.equal(fields.content, 'line1\nline2\nline3')
  assert.equal(fields.category, '安全/合规')
  assert.equal(fields.enabled, false)
})

test('SEVERITIES are exactly the contract values', () => {
  assert.deepEqual(SEVERITIES, ['must', 'should', 'may'])
})

test('summaryOf picks the first non-empty line and caps at 80 chars', () => {
  assert.equal(summaryOf('\n\n  第一行  \n第二行'), '第一行')
  assert.equal(summaryOf('x'.repeat(200)).length, 80)
  assert.ok(summaryOf('x'.repeat(200)).endsWith('…'))
})

/* ---------------------------------------------------------------- digest */

test('digestText handles an empty library and enabled-only rules', () => {
  assert.match(digestText([]), /当前没有启用中的规则/)
  const rules = [
    { id: 'a', title: '启用规则', content: '正文第一行', category: 'general', severity: 'must', enabled: true },
    { id: 'b', title: '停用规则', content: '不要出现', category: 'general', severity: 'should', enabled: false },
  ]
  const text = digestText(rules)
  assert.match(text, /\[?【必须】启用规则/)
  assert.match(text, /正文第一行/)
  assert.doesNotMatch(text, /停用规则/)
  assert.match(text, /agent_rules/)
})

test('digestText caps the index and states the remainder', () => {
  const rules = Array.from({ length: 45 }, (_, index) => ({
    id: 'r' + String(index),
    title: '规则' + String(index),
    content: '内容' + String(index),
    category: 'general',
    severity: 'should',
    enabled: true,
  }))
  const text = digestText(rules)
  assert.match(text, /另有 5 条/)
  assert.equal((text.match(/^- 【/gm) ?? []).length, 40)
})

test('previewText matches the injected digest', () => {
  const rules = [{ id: 'r', title: 'T', content: 'C', category: 'general', severity: 'must', enabled: true }]
  assert.deepEqual(previewText(rules), { text: digestText(rules), chars: digestText(rules).length })
})

/* ------------------------------------------------------------------ tool */

test('toolListText returns full text, honors filters and truncates honestly', () => {
  const rules = [
    { id: 'a', title: 'A', content: '全文 A', category: 'coding', severity: 'must', enabled: true, updatedAt: 1 },
    { id: 'b', title: 'B', content: '全文 B', category: 'general', severity: 'should', enabled: false, updatedAt: 1 },
  ]
  const all = toolListText(rules)
  assert.match(all.text, /全文 A/)
  assert.doesNotMatch(all.text, /全文 B/)
  const withDisabled = toolListText(rules, { includeDisabled: true })
  assert.match(withDisabled.text, /全文 B/)
  const filtered = toolListText(rules, { category: 'coding' })
  assert.match(filtered.text, /全文 A/)
  assert.doesNotMatch(filtered.text, /全文 B/)
  const empty = toolListText([])
  assert.match(empty.text, /规则库为空/)
  const longRules = [
    { id: 'a', title: 'A', content: 'A'.repeat(2000), category: 'coding', severity: 'must', enabled: true, updatedAt: 1 },
    { id: 'b', title: 'B', content: 'B'.repeat(2000), category: 'coding', severity: 'must', enabled: true, updatedAt: 1 },
  ]
  const bounded = toolListText(longRules, { maxChars: 2200 })
  assert.equal(bounded.truncated, true)
  assert.match(bounded.text, /输出已达长度上限/)
})

test('toolListText states a cap when content overflows the budget', () => {
  const rules = Array.from({ length: 5 }, (_, index) => ({
    id: 'r' + String(index),
    title: '规则' + String(index),
    content: 'x'.repeat(4000),
    category: 'general',
    severity: 'must',
    enabled: true,
    updatedAt: 1,
  }))
  const bounded = toolListText(rules, { maxChars: 9000 })
  assert.equal(bounded.truncated, true)
  assert.match(bounded.text, /输出已达长度上限/)
})

test('toolGetText and toolSearchText behave', () => {
  const rules = [
    { id: 'rule-a', title: '安全规则', content: '不要泄露密钥', category: 'security', severity: 'must', enabled: true, updatedAt: 1 },
    { id: 'rule-b', title: '代码规则', content: '先读后改', category: 'coding', severity: 'should', enabled: false, updatedAt: 1 },
  ]
  const found = toolGetText(rules, 'RULE-A')
  assert.equal(found.found, true)
  assert.match(found.text, /不要泄露密钥/)
  assert.equal(toolGetText(rules, 'missing').found, false)

  const search = toolSearchText(rules, '先读后改')
  assert.equal(search.count, 0)
  assert.match(search.text, /没有命中/)
  const searchDisabled = toolSearchText(rules, '先读后改', { includeDisabled: true })
  assert.equal(searchDisabled.count, 1)
  assert.match(searchDisabled.text, /代码规则/)
  assert.match(searchDisabled.text, /rule-b/)
})

/* ----------------------------------------------------------------- store */

test('store: create, persist, reload, update, delete', async (t) => {
  const store = tempStore(t)
  const created = await store.save({ title: '第一条', content: '正文一', severity: 'must', category: 'coding' })
  assert.match(created.ruleId, /^rule-/)
  assert.ok(existsSync(store.file))

  const reloaded = new RulesStore({ dataDir: store.dataDir })
  const snapshot = reloaded.snapshot()
  assert.equal(snapshot.rules.length, 1)
  assert.equal(snapshot.rules[0].title, '第一条')
  assert.equal(snapshot.rules[0].category, 'coding')
  assert.equal(typeof snapshot.rules[0].createdAt, 'number')

  const updated = await reloaded.save({ id: snapshot.rules[0].id, title: '改名', content: '正文二', severity: 'should' })
  assert.equal(updated.ruleId, snapshot.rules[0].id)
  const after = reloaded.snapshot()
  assert.equal(after.rules[0].title, '改名')
  assert.equal(after.rules[0].severity, 'should')
  assert.equal(after.rules[0].category, 'general')
  assert.ok(after.rules[0].updatedAt >= after.rules[0].createdAt)

  await assert.rejects(reloaded.save({ id: 'rule-does-not-exist', title: 'x', content: 'y', severity: 'must' }), (error) => {
    assert.equal(error.code, 'NOT_FOUND')
    return true
  })

  await reloaded.remove(after.rules[0].id)
  assert.equal(reloaded.snapshot().rules.length, 0)
  assert.ok(existsSync(reloaded.backupFile), 'previous revision kept as .bak')
})

test('store: setEnabled, move, and edge no-ops', async (t) => {
  const store = tempStore(t)
  const a = (await store.save({ title: 'A', content: 'a', severity: 'must' })).ruleId
  const b = (await store.save({ title: 'B', content: 'b', severity: 'must' })).ruleId
  const c = (await store.save({ title: 'C', content: 'c', severity: 'must' })).ruleId

  await store.setEnabled(b, false)
  assert.deepEqual(store.snapshot().rules.map((rule) => rule.enabled), [true, false, true])

  await store.move(c, 'up')
  assert.deepEqual(store.snapshot().rules.map((rule) => rule.id), [a, c, b])
  await store.move(a, 'up') // already first: no-op
  assert.deepEqual(store.snapshot().rules.map((rule) => rule.id), [a, c, b])
  await store.move(b, 'down') // already last: no-op
  assert.deepEqual(store.snapshot().rules.map((rule) => rule.id), [a, c, b])
  await assert.rejects(store.move(a, 'sideways'), (error) => error.code === 'VALIDATION')
})

test('store: seed is additive and idempotent', async (t) => {
  const store = tempStore(t)
  const first = await store.seed()
  assert.equal(first.added, 7)
  assert.equal(store.snapshot().rules.length, 7)
  const second = await store.seed()
  assert.equal(second.added, 0)
  assert.equal(second.skipped, 7)
  assert.equal(store.snapshot().rules.length, 7)
})

test('normalizeDocument drops invalid records and reports load stats', () => {
  const valid = { id: 'rule-a', title: 'A', content: 'a', category: 'general', severity: 'must', enabled: true }
  const document = normalizeDocument({ rules: [valid, { title: 'no id' }, null, 'nope'] })
  assert.equal(document.rules.length, 1)
  assert.deepEqual(document.loadStats, { invalid: 3, overflow: 0 })

  const many = Array.from({ length: 205 }, (_, index) => ({
    id: 'rule-' + String(index),
    title: 'T' + String(index),
    content: 'c',
    category: 'general',
    severity: 'must',
    enabled: true,
  }))
  const capped = normalizeDocument({ rules: many })
  assert.equal(capped.rules.length, 200)
  assert.deepEqual(capped.loadStats, { invalid: 0, overflow: 5 })
})

test('store: seed respects the rule count limit', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-rules-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new RulesStore({ dataDir: dir, maxRules: 2 })
  const result = await store.seed()
  assert.equal(result.added, 2)
  assert.equal(store.snapshot().rules.length, 2)
  const again = await store.seed()
  assert.equal(again.added, 0)
})

test('store: enforces the rule count limit', async (t) => {
  const store = new RulesStore({ dataDir: mkdtempSync(path.join(tmpdir(), 'agent-rules-test-')), maxRules: 2 })
  t.after(() => rmSync(store.dataDir, { recursive: true, force: true }))
  await store.save({ title: 'A', content: 'a', severity: 'must' })
  await store.save({ title: 'B', content: 'b', severity: 'must' })
  await assert.rejects(store.save({ title: 'C', content: 'c', severity: 'must' }), (error) => error.code === 'LIMIT')
})

test('store: corrupt file is an explicit INTERNAL error and backup is named', async (t) => {
  const store = tempStore(t)
  await store.save({ title: 'A', content: 'a', severity: 'must' })
  writeFileSync(store.file, '{ not json', 'utf8')
  assert.throws(() => store.snapshot(), (error) => {
    assert.equal(error.code, 'INTERNAL')
    assert.match(error.message, /规则文件损坏/)
    assert.match(error.message, new RegExp(store.backupFile.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')))
    return true
  })
})

test('store: state payload matches the contract shape', async (t) => {
  const store = tempStore(t)
  await store.save({ title: 'A', content: 'a', severity: 'must' })
  await store.save({ title: 'B', content: 'b', severity: 'should', enabled: false })
  const state = store.state()
  assert.deepEqual(state.count, { total: 2, enabled: 1 })
  assert.equal(state.dataFile, store.file)
  assert.equal(state.limits.maxRules, 200)
  assert.equal(state.limits.contentMax, 8000)
  assert.equal(state.rules.length, 2)
  assert.equal(typeof state.updatedAt, 'number')
})

test('store: cache sees an external rewrite with a different size', async (t) => {
  const store = tempStore(t)
  await store.save({ title: 'A', content: 'a', severity: 'must' })
  assert.equal(store.snapshot().rules.length, 1)
  const document = JSON.parse(readFileSync(store.file, 'utf8'))
  writeFileSync(store.file, JSON.stringify(document, null, 2) + '\n', 'utf8')
  assert.equal(store.snapshot().rules.length, 1)
})

test('store: rejects invalid ids and non-boolean enabled values', async (t) => {
  const store = tempStore(t)
  await assert.rejects(store.save({ id: 123, title: 'A', content: 'a', severity: 'must' }), (error) => error.code === 'VALIDATION')
  await assert.rejects(store.save({ id: '   ', title: 'A', content: 'a', severity: 'must' }), (error) => error.code === 'VALIDATION')
  const ruleId = (await store.save({ title: 'A', content: 'a', severity: 'must' })).ruleId
  await assert.rejects(store.setEnabled(ruleId, 'false'), (error) => error.code === 'VALIDATION')
})

test('store: failed persist never leaks an unpersisted mutation', async (t) => {
  const store = tempStore(t)
  await store.save({ title: 'A', content: 'a', severity: 'must' })
  const realPersist = store.persist.bind(store)
  store.persist = () => {
    throw new RulesError('INTERNAL', 'forced persist failure')
  }
  await assert.rejects(store.save({ title: 'B', content: 'b', severity: 'must' }), (error) => error.code === 'INTERNAL')
  store.persist = realPersist
  const rules = store.snapshot().rules
  assert.equal(rules.length, 1)
  assert.equal(rules[0].title, 'A')
})

test('store: recreates a removed data directory on the next write', async (t) => {
  const store = tempStore(t)
  await store.save({ title: 'A', content: 'a', severity: 'must' })
  rmSync(store.dataDir, { recursive: true, force: true })
  // Reads must keep working and report an empty library.
  assert.equal(store.snapshot().rules.length, 0)
  // The next write must recreate the directory instead of failing ENOENT.
  await store.save({ title: 'B', content: 'b', severity: 'must' })
  assert.equal(store.snapshot().rules.length, 1)
  assert.ok(existsSync(path.join(store.dataDir, 'rules.json')))
})

test('resolveDataDir prefers the profile dir and honors overrides', () => {
  const fakeCtx = { get: (name) => (name === 'profileContext' ? { dir: 'C:\\profiles\\demo' } : undefined) }
  assert.equal(resolveDataDir(fakeCtx), path.join('C:\\profiles\\demo', 'agent-rules'))
  assert.equal(resolveDataDir(fakeCtx, 'D:\\custom\\dir'), path.resolve('D:\\custom\\dir'))
})

/* ------------------------------------------------------------------ http */

test('http: state, preview, writes, guards and errors', async (t) => {
  const store = tempStore(t)
  const server = await startServer(t, store)
  const writeHeaders = { 'x-agent-rules': '1' }

  const empty = await request(server, 'GET', '/agent-rules/api/state')
  assert.equal(empty.status, 200)
  assert.equal(empty.json.ok, true)
  assert.equal(empty.json.data.rules.length, 0)
  assert.equal(empty.json.data.count.total, 0)

  const blocked = await request(server, 'POST', '/agent-rules/api/save', {
    body: { title: 'A', content: 'a', severity: 'must' },
  })
  assert.equal(blocked.status, 403)
  assert.equal(blocked.json.code, 'WRITE_PROTECTED')

  const noContentType = await request(server, 'POST', '/agent-rules/api/save', {
    headers: { 'x-agent-rules': '1' },
    body: { title: 'A', content: 'a', severity: 'must' },
    omitContentType: true,
  })
  assert.equal(noContentType.status, 403)
  assert.equal(noContentType.json.code, 'WRITE_PROTECTED')

  const invalid = await request(server, 'POST', '/agent-rules/api/save', {
    headers: writeHeaders,
    body: { title: '', content: 'a', severity: 'must' },
  })
  assert.equal(invalid.status, 400)
  assert.equal(invalid.json.code, 'VALIDATION')

  const saved = await request(server, 'POST', '/agent-rules/api/save', {
    headers: writeHeaders,
    body: { title: '先读后改', content: '改文件前先读', severity: 'must', category: 'coding' },
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.json.data.rules.length, 1)
  const ruleId = saved.json.data.ruleId
  assert.match(ruleId, /^rule-/)

  const preview = await request(server, 'GET', '/agent-rules/api/preview')
  assert.equal(preview.status, 200)
  assert.match(preview.json.data.text, /先读后改/)
  assert.match(preview.json.data.text, /【必须】/)
  assert.equal(preview.json.data.chars, preview.json.data.text.length)

  const toggled = await request(server, 'POST', '/agent-rules/api/set-enabled', {
    headers: writeHeaders,
    body: { id: ruleId, enabled: false },
  })
  assert.equal(toggled.status, 200)
  assert.equal(toggled.json.data.rules[0].enabled, false)

  const badEnabled = await request(server, 'POST', '/agent-rules/api/set-enabled', {
    headers: writeHeaders,
    body: { id: ruleId, enabled: 'true' },
  })
  assert.equal(badEnabled.status, 400)
  assert.equal(badEnabled.json.code, 'VALIDATION')

  const seeded = await request(server, 'POST', '/agent-rules/api/seed', {
    headers: writeHeaders,
    body: {},
  })
  assert.equal(seeded.status, 200)
  assert.equal(seeded.json.data.added, 7)

  const removed = await request(server, 'POST', '/agent-rules/api/delete', {
    headers: writeHeaders,
    body: { id: ruleId },
  })
  assert.equal(removed.status, 200)
  assert.equal(removed.json.data.rules.length, 7)

  const savedWithCharset = await request(server, 'POST', '/agent-rules/api/save', {
    headers: writeHeaders,
    contentType: 'application/json; charset=utf-8',
    body: { title: '带 charset', content: '内容', severity: 'should' },
  })
  assert.equal(savedWithCharset.status, 200)

  const deleteMissing = await request(server, 'POST', '/agent-rules/api/delete', {
    headers: writeHeaders,
    body: { id: 'rule-missing' },
  })
  assert.equal(deleteMissing.status, 404)
  assert.equal(deleteMissing.json.code, 'NOT_FOUND')

  const moveMissing = await request(server, 'POST', '/agent-rules/api/move', {
    headers: writeHeaders,
    body: { id: 'rule-missing', direction: 'up' },
  })
  assert.equal(moveMissing.status, 404)

  const unknown = await request(server, 'GET', '/agent-rules/api/nope')
  assert.equal(unknown.status, 404)

  const badMethod = await request(server, 'PUT', '/agent-rules/api/save')
  assert.equal(badMethod.status, 405)

  const badJson = await request(server, 'POST', '/agent-rules/api/save', {
    headers: writeHeaders,
    rawBody: '{ not json',
  })
  assert.equal(badJson.status, 400)
  assert.equal(badJson.json.code, 'VALIDATION')
})

test('http: cross-origin requests are rejected', async (t) => {
  const store = tempStore(t)
  const server = await startServer(t, store)
  const response = await request(server, 'GET', '/agent-rules/api/state', {
    headers: { origin: 'http://evil.example' },
  })
  assert.equal(response.status, 403)
  assert.equal(response.json.code, 'WRITE_PROTECTED')
})

test('http: createHost registers a prefix route with the expected shape', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-rules-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const registered = []
  const fakeCtx = {
    webServer: {
      register(route) {
        registered.push(route)
        return () => {
          registered.pop()
        }
      },
    },
  }
  const dispose = createHost(fakeCtx, new RulesStore({ dataDir: dir }))
  assert.equal(registered.length, 1)
  assert.equal(registered[0].kind, 'prefix')
  assert.equal(registered[0].path, '/agent-rules')
  assert.equal(typeof registered[0].handler, 'function')
  assert.equal(typeof dispose, 'function')
  dispose()
  assert.equal(registered.length, 0)
})

/* ------------------------------------------------------------- tool build */

test('agent_rules tool: list/get/search through the store', async (t) => {
  const store = tempStore(t)
  await store.save({ title: '先读后改', content: '改文件前先读文件', severity: 'must', category: 'coding' })
  await store.save({ title: '不要泄露密钥', content: '禁止把密钥写入文件', severity: 'must', category: 'security' })
  const tool = buildToolDefinition(store)
  assert.equal(tool.name, 'agent_rules')
  assert.equal(tool.parameters.type, 'object')

  const list = await tool.execute({ action: 'list' })
  assert.match(list.text, /改文件前先读文件/)
  assert.match(list.text, /禁止把密钥写入文件/)
  assert.equal(list.count, 2)

  const one = await tool.execute({ action: 'get', id: list.text.match(/id: (rule-[a-z0-9-]+)/)[1] })
  assert.equal(one.found, true)
  assert.match(one.text, /改文件前先读文件/)

  const search = await tool.execute({ action: 'search', query: '密钥' })
  assert.equal(search.count, 1)
  assert.match(search.text, /不要泄露密钥/)

  const rendered = tool.output.render({}, list)
  assert.equal(rendered.length, 1)
  assert.equal(rendered[0].type, 'text')
  assert.match(rendered[0].text, /改文件前先读文件/)
})

test('agent_rules tool: reports an unreadable library without throwing', async (t) => {
  const store = tempStore(t)
  await store.save({ title: 'A', content: 'a', severity: 'must' })
  writeFileSync(store.file, 'broken', 'utf8')
  const tool = buildToolDefinition(store)
  const result = await tool.execute({ action: 'list' })
  assert.equal(result.error, true)
  assert.match(result.text, /规则库读取失败/)
})
