/**
 * agent-rules — Host HTTP half.
 *
 * The Settings page (Client half) is a same-origin page, so it talks to this
 * API with plain `fetch('/agent-rules/api/...')`. Nothing here needs a Cordis
 * client service or a session; the route is registered on the DSH web server
 * and removed when the plugin unloads.
 *
 * Guards:
 *  - same-origin only: a browser-set Origin must match the Host header,
 *  - every write must carry `x-agent-rules: 1` (a custom header cannot be sent
 *    cross-origin without a CORS preflight this server never grants),
 *  - JSON bodies are size-bounded and parsed defensively,
 *  - every failure is a stable `{ ok: false, code, error }` envelope.
 */
import { RulesError } from './rules.js'

export const ROUTE_PREFIX = '/agent-rules'
export const API_PREFIX = '/agent-rules/api'
export const VERSION = '1.0.0'

const WRITE_HEADER = 'x-agent-rules'
const MAX_BODY_BYTES = 256 * 1024

const STATUS_BY_CODE = {
  VALIDATION: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  LIMIT: 409,
  WRITE_PROTECTED: 403,
  INTERNAL: 500,
}

const log = (...args) => {
  try {
    console.warn('[agent-rules]', ...args)
  } catch {
    // Never let logging break a request.
  }
}

/** Send one JSON response. */
function sendJson(response, status, payload) {
  const body = JSON.stringify(payload)
  try {
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(body),
    })
    response.end(body)
  } catch (error) {
    log('failed to send response:', error)
  }
}

/** Read and JSON-parse a request body with a hard size limit. */
function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    request.on('data', (chunk) => {
      if (settled) return
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        fail(new RulesError('VALIDATION', '请求体过大（上限 ' + String(Math.floor(MAX_BODY_BYTES / 1024)) + ' KiB）。'))
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (settled) return
      settled = true
      if (chunks.length === 0) {
        resolve({})
        return
      }
      const text = Buffer.concat(chunks).toString('utf8')
      if (text.trim() === '') {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(text))
      } catch {
        reject(new RulesError('VALIDATION', '请求体不是合法 JSON。'))
      }
    })
    request.on('error', (error) => {
      fail(new RulesError('INTERNAL', '读取请求失败：' + messageOf(error)))
    })
  })
}

/** Whether a browser-sent Origin belongs to this same host. */
function sameOrigin(request) {
  const origin = request.headers.origin
  if (typeof origin !== 'string' || origin === '') return true
  const host = request.headers.host
  if (typeof host !== 'string' || host === '') return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

/** The shared `State` payload shape (see CONTRACT §3.1). */
function stateOf(store) {
  return store.state()
}

/** Dispatch one write endpoint. */
async function dispatchWrite(store, endpoint, body) {
  const payload = body !== null && typeof body === 'object' ? body : {}
  if (endpoint === 'save') {
    const result = await store.save(payload)
    return { ...store.state(), ruleId: result.ruleId }
  }
  if (endpoint === 'delete') {
    await store.remove(payload.id)
    return store.state()
  }
  if (endpoint === 'set-enabled') {
    // Do not coerce here: the store validates that `enabled` is a real boolean
    // and answers VALIDATION otherwise (a coercion would silently disable).
    await store.setEnabled(payload.id, payload.enabled)
    return store.state()
  }
  if (endpoint === 'move') {
    await store.move(payload.id, payload.direction)
    return store.state()
  }
  if (endpoint === 'seed') {
    const result = await store.seed()
    return { ...store.state(), added: result.added, skipped: result.skipped }
  }
  throw new RulesError('NOT_FOUND', '未知的写接口：' + String(endpoint))
}

/**
 * Handle one request under `/agent-rules`.
 * Exported for tests; the Cordis entry point registers it on `webServer`.
 * @param {import('./store.js').RulesStore} store
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:http').ServerResponse} response
 */
export async function handleRequest(store, request, response) {
  try {
    if (!sameOrigin(request)) {
      sendJson(response, 403, { ok: false, code: 'WRITE_PROTECTED', error: '拒绝跨源请求。' })
      return
    }
    if (reqMethod(request) === 'GET') {
      const url = safeUrl(request)
      if (url === undefined) {
        sendJson(response, 404, { ok: false, code: 'NOT_FOUND', error: '无法解析请求地址。' })
        return
      }
      if (url.pathname === API_PREFIX + '/state') {
        sendJson(response, 200, { ok: true, data: stateOf(store) })
        return
      }
      if (url.pathname === API_PREFIX + '/preview') {
        sendJson(response, 200, { ok: true, data: store.preview() })
        return
      }
      if (url.pathname === ROUTE_PREFIX || url.pathname === ROUTE_PREFIX + '/') {
        sendJson(response, 200, { ok: true, data: { name: 'agent-rules', version: VERSION, api: API_PREFIX, methods: ['state', 'preview'] } })
        return
      }
      sendJson(response, 404, { ok: false, code: 'NOT_FOUND', error: '未知接口：GET ' + url.pathname })
      return
    }
    if (reqMethod(request) !== 'POST') {
      sendJson(response, 405, { ok: false, code: 'NOT_FOUND', error: '只支持 GET / POST。' })
      return
    }
    if (request.headers[WRITE_HEADER] !== '1') {
      sendJson(response, 403, { ok: false, code: 'WRITE_PROTECTED', error: '写操作缺少 ' + WRITE_HEADER + ': 1 请求头。' })
      return
    }
    const contentType = String(request.headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase()
    if (contentType !== 'application/json') {
      sendJson(response, 403, { ok: false, code: 'WRITE_PROTECTED', error: '写操作必须使用 content-type: application/json。' })
      return
    }
    const url = safeUrl(request)
    if (url === undefined || !url.pathname.startsWith(API_PREFIX + '/')) {
      sendJson(response, 404, { ok: false, code: 'NOT_FOUND', error: '未知接口。' })
      return
    }
    const endpoint = url.pathname.slice((API_PREFIX + '/').length)
    if (endpoint === '' || endpoint.includes('/')) {
      sendJson(response, 404, { ok: false, code: 'NOT_FOUND', error: '未知接口：POST ' + url.pathname })
      return
    }
    const body = await readBody(request)
    const data = await dispatchWrite(store, endpoint, body)
    sendJson(response, 200, { ok: true, data })
  } catch (error) {
    const rulesError = error instanceof RulesError
      ? error
      : new RulesError('INTERNAL', '内部错误：' + messageOf(error))
    if (!(error instanceof RulesError)) log('request failed:', error)
    const status = STATUS_BY_CODE[rulesError.code] ?? 500
    sendJson(response, status, { ok: false, code: rulesError.code, error: rulesError.message })
  }
}

/** The request method, normalized. */
function reqMethod(request) {
  return typeof request.method === 'string' ? request.method.toUpperCase() : ''
}

/** Parse the request URL defensively. */
function safeUrl(request) {
  const raw = typeof request.url === 'string' && request.url !== '' ? request.url : '/'
  try {
    return new URL(raw, 'http://dsh.internal')
  } catch {
    return undefined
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
 * Register the API on the DSH web server.
 * @param {object} ctx Cordis context that has `webServer`
 * @param {import('./store.js').RulesStore} store
 * @returns {() => void} disposer
 */
export function createHost(ctx, store) {
  const handler = (request, response) => {
    handleRequest(store, request, response).catch((error) => {
      log('unhandled request failure:', error)
      if (!response.headersSent) {
        sendJson(response, 500, { ok: false, code: 'INTERNAL', error: '内部错误：' + messageOf(error) })
      } else {
        try {
          response.destroy()
        } catch {
          // The socket may already be gone.
        }
      }
    })
  }
  return ctx.webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler })
}
