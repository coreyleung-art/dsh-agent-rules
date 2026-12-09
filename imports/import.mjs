/**
 * Import adapted rules into the live agent-rules library.
 *
 * Reads a JSON file shaped as `{ rules: [{ title, content, category, severity, enabled }] }`,
 * fetches the current library over the plugin's same-origin HTTP API, skips
 * rules whose title already exists (idempotent), creates the rest, then prints
 * the resulting state and the system-prompt preview.
 *
 *   node agent-rules/imports/import.mjs [rulesFile] [baseUrl]
 *
 * Never deletes or edits existing rules; a failed save aborts after reporting.
 */
import fs from 'node:fs'
import http from 'node:http'

const rulesFile = process.argv[2] ?? new URL('./ai-engineering-general.rules.json', import.meta.url)
const baseUrl = new URL(process.argv[3] ?? 'http://127.0.0.1:51053')
const WRITE_HEADERS = { 'x-agent-rules': '1' }

/** One HTTP round-trip. */
function call(method, requestPath, body) {
  const payload = body === undefined ? undefined : JSON.stringify(body)
  const headers = { accept: 'application/json' }
  if (payload !== undefined) {
    headers['content-type'] = 'application/json'
    headers['content-length'] = String(Buffer.byteLength(payload))
    Object.assign(headers, WRITE_HEADERS)
  }
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: baseUrl.hostname, port: baseUrl.port, method, path: requestPath, headers },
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
    if (payload !== undefined) request.write(payload)
    request.end()
  })
}

const source = JSON.parse(fs.readFileSync(rulesFile, 'utf8'))
const incoming = Array.isArray(source.rules) ? source.rules : []
if (incoming.length === 0) {
  console.error('no rules found in ' + String(rulesFile))
  process.exitCode = 1
} else {
  const before = await call('GET', '/agent-rules/api/state')
  if (before.status !== 200 || before.json?.ok !== true) {
    console.error('cannot read current library:', before.status, before.text.slice(0, 200))
    process.exitCode = 1
  } else {
    const existingTitles = new Set(
      before.json.data.rules.map((rule) => String(rule.title).trim().toLowerCase()),
    )
    let created = 0
    let skipped = 0
    for (const rule of incoming) {
      const title = String(rule.title ?? '').trim()
      if (title === '' || existingTitles.has(title.toLowerCase())) {
        skipped += 1
        console.log('SKIP  ' + (title === '' ? '(empty title)' : title))
        continue
      }
      const saved = await call('POST', '/agent-rules/api/save', rule)
      if (saved.status !== 200 || saved.json?.ok !== true) {
        console.error('FAIL  ' + title + ' -> ' + String(saved.status) + ' ' + saved.text.slice(0, 200))
        process.exitCode = 1
        break
      }
      existingTitles.add(title.toLowerCase())
      created += 1
      console.log('ADD   ' + title + '  (' + String(saved.json.data.ruleId) + ')')
    }

    const after = await call('GET', '/agent-rules/api/state')
    const preview = await call('GET', '/agent-rules/api/preview')
    console.log('')
    console.log('created=' + String(created) + ' skipped=' + String(skipped) + ' total=' + String(after.json?.data?.count?.total ?? '?'))
    console.log('dataFile=' + String(after.json?.data?.dataFile ?? '?'))
    if (preview.status === 200 && preview.json?.ok === true) {
      console.log('--- system-prompt preview (' + String(preview.json.data.chars) + ' chars) ---')
      console.log(preview.json.data.text)
    } else {
      console.error('preview unavailable:', preview.status)
      process.exitCode = 1
    }
  }
}
