/**
 * Live smoke test for an installed dsh-agent-rules plugin.
 *
 * Talks to the running DSH web server exactly like the Settings page does and
 * restores the rule library to its pre-test state (it only adds and removes
 * one temporary rule; it never seeds examples into the user's library).
 *
 *   node tests/live-smoke.mjs [baseUrl]
 *
 * Exit code 0 = every check passed.
 */
import assert from 'node:assert/strict'
import http from 'node:http'

const baseUrl = process.argv[2] ?? 'http://127.0.0.1:51053'
const target = new URL(baseUrl)
const writeHeaders = { 'x-agent-rules': '1' }

/** One HTTP round-trip; returns { status, json, text }. */
function call(method, requestPath, options = {}) {
  const body = options.body === undefined ? undefined : JSON.stringify(options.body)
  const headers = { ...(options.headers ?? {}) }
  if (body !== undefined && options.omitContentType !== true) {
    headers['content-type'] = 'application/json'
  }
  if (body !== undefined) {
    headers['content-length'] = String(Buffer.byteLength(body))
  }
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: target.hostname, port: target.port, method, path: requestPath, headers },
      (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json
          try {
            json = text === '' ? undefined : JSON.parse(text)
          } catch {
            json = undefined
          }
          resolve({ status: response.statusCode, json, text })
        })
      },
    )
    request.on('error', reject)
    if (body !== undefined) request.write(body)
    request.end()
  })
}

const checks = []
/** Record one named check. */
function check(name, run) {
  checks.push({ name, run })
}

let createdId = ''
const title = 'live-smoke-' + Date.now()

check('GET /agent-rules/api/state returns the contract shape', async () => {
  const response = await call('GET', '/agent-rules/api/state')
  assert.equal(response.status, 200)
  assert.equal(response.json.ok, true)
  assert.ok(Array.isArray(response.json.data.rules))
  assert.equal(typeof response.json.data.count.total, 'number')
  assert.equal(typeof response.json.data.count.enabled, 'number')
  assert.equal(typeof response.json.data.dataFile, 'string')
  assert.equal(response.json.data.limits.maxRules, 200)
})

check('GET /agent-rules/api/preview returns text + chars', async () => {
  const response = await call('GET', '/agent-rules/api/preview')
  assert.equal(response.status, 200)
  assert.equal(typeof response.json.data.text, 'string')
  assert.equal(response.json.data.chars, response.json.data.text.length)
})

check('write without x-agent-rules header is rejected', async () => {
  const response = await call('POST', '/agent-rules/api/save', {
    body: { title: 'should-not-exist', content: 'x', severity: 'must' },
  })
  assert.equal(response.status, 403)
  assert.equal(response.json.code, 'WRITE_PROTECTED')
})

check('write without application/json content-type is rejected', async () => {
  const response = await call('POST', '/agent-rules/api/save', {
    headers: writeHeaders,
    body: { title: 'should-not-exist', content: 'x', severity: 'must' },
    omitContentType: true,
  })
  assert.equal(response.status, 403)
  assert.equal(response.json.code, 'WRITE_PROTECTED')
})

check('save creates a rule and preview reflects it', async () => {
  const response = await call('POST', '/agent-rules/api/save', {
    headers: writeHeaders,
    body: { title, content: 'live smoke rule content', severity: 'must', category: 'general' },
  })
  assert.equal(response.status, 200)
  assert.equal(response.json.ok, true)
  createdId = response.json.data.ruleId
  assert.match(createdId, /^rule-/)
  const preview = await call('GET', '/agent-rules/api/preview')
  assert.ok(preview.json.data.text.includes(title), 'preview should contain the new rule title')
})

check('set-enabled toggles the rule', async () => {
  const response = await call('POST', '/agent-rules/api/set-enabled', {
    headers: writeHeaders,
    body: { id: createdId, enabled: false },
  })
  assert.equal(response.status, 200)
  const rule = response.json.data.rules.find((candidate) => candidate.id === createdId)
  assert.equal(rule.enabled, false)
})

check('validation errors are reported, not swallowed', async () => {
  const response = await call('POST', '/agent-rules/api/save', {
    headers: writeHeaders,
    body: { title: '', content: 'x', severity: 'must' },
  })
  assert.equal(response.status, 400)
  assert.equal(response.json.code, 'VALIDATION')
})

check('delete removes the temporary rule and restores the original count', async () => {
  const before = await call('GET', '/agent-rules/api/state')
  const response = await call('POST', '/agent-rules/api/delete', {
    headers: writeHeaders,
    body: { id: createdId },
  })
  assert.equal(response.status, 200)
  assert.equal(response.json.ok, true)
  assert.equal(response.json.data.count.total, before.json.data.count.total - 1)
  const after = await call('GET', '/agent-rules/api/state')
  assert.equal(after.json.data.rules.some((rule) => rule.id === createdId), false)
})

let failed = 0
for (const { name, run } of checks) {
  try {
    await run()
    console.log('PASS ' + name)
  } catch (error) {
    failed += 1
    console.error('FAIL ' + name)
    console.error('     ' + (error instanceof Error ? error.message : String(error)))
  }
}
console.log('')
console.log(failed === 0 ? 'live smoke: all ' + String(checks.length) + ' checks passed' : 'live smoke: ' + String(failed) + ' check(s) failed')
process.exitCode = failed === 0 ? 0 : 1
