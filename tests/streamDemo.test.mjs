// /api/stream in demo mode (STREAM_DEMO=1), OFFLINE.
// node --test runs each file in its own process, so setting the env var here
// does not leak into server.test.mjs. STREAM_DEMO is read when server/index.js
// is imported, so it is set before the import. fetch and every non-loopback
// socket are blocked: the demo reply must come back without any outbound call
// (the player only fetches the Apple test clip later, in the browser).
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'

process.env.STREAM_DEMO = '1'

const realFetch = globalThis.fetch
const realConnect = net.Socket.prototype.connect
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost', undefined])
const sockets = []
const unexpected = []
let server
let base

net.Socket.prototype.connect = function (...args) {
  const opts = typeof args[0] === 'object' && args[0] !== null ? (Array.isArray(args[0]) ? args[0][0] : args[0]) : { port: args[0], host: typeof args[1] === 'string' ? args[1] : undefined }
  if (!opts?.path && !LOOPBACK.has(opts?.host)) {
    sockets.push(`${opts?.host}:${opts?.port}`)
    process.nextTick(() => this.destroy(new Error(`test blocked a socket to ${opts?.host}:${opts?.port}`)))
    return this
  }
  return realConnect.apply(this, args)
}

before(async () => {
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url
    if (base && url.startsWith(base)) return realFetch(input, init)
    unexpected.push(url)
    throw new Error(`test blocked an outbound request to ${url}`)
  }
  const { default: app } = await import('../server/index.js')
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve)
  })
  base = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  globalThis.fetch = realFetch
  net.Socket.prototype.connect = realConnect
  delete process.env.STREAM_DEMO
  if (server) {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
})

const getJson = async (p) => {
  const res = await fetch(base + p)
  return { status: res.status, body: await res.json() }
}

test('demo: sub reply has the stream contract shape and the made-up skip windows', async () => {
  const { status, body } = await getJson('/api/stream?anilist=21&ep=1&type=sub')
  assert.equal(status, 200)
  assert.equal(body.ok, true)
  assert.match(body.m3u8, /^https:\/\/.+\.m3u8$/)
  assert.deepEqual(body.subtitles, [])
  assert.deepEqual(body.headers, {})
  assert.deepEqual(body.intro, { start: 5, end: 35 })
  assert.deepEqual(body.outro, { start: 570, end: 600 })
  assert.equal(body.type, 'sub')
  assert.match(body.provider, /demo/)
})

test('demo: type=dub is echoed; anything else is sub', async () => {
  assert.equal((await getJson('/api/stream?anilist=21&ep=1&type=dub')).body.type, 'dub')
  assert.equal((await getJson('/api/stream?anilist=21&ep=1&type=raw')).body.type, 'sub')
  assert.equal((await getJson('/api/stream?anilist=21&ep=1')).body.type, 'sub')
})

test('demo: the shared DEMO_STREAM object is not mutated between replies', async () => {
  await getJson('/api/stream?anilist=21&ep=1&type=dub')
  const { body } = await getJson('/api/stream?anilist=21&ep=2&type=sub')
  assert.equal(body.type, 'sub')
  assert.deepEqual(body.intro, { start: 5, end: 35 })
})

test('demo: missing anilist/ep is still refused with ok:false (no 502)', async () => {
  for (const q of ['', '?anilist=21', '?ep=1', '?anilist=abc&ep=1', '?anilist=21&ep=0']) {
    const { status, body } = await getJson('/api/stream' + q)
    assert.equal(status, 200, q)
    assert.equal(body.ok, false, q)
    assert.match(body.error, /required/, q)
  }
})

test('no outbound request or socket was attempted', () => {
  assert.deepEqual(unexpected, [])
  assert.deepEqual(sockets, [])
})

// ── Relay rules in dev + demo mode (NODE_ENV unset, STREAM_DEMO=1) ─────────────
test('dev mode: localhost origins allowed, live origins allowed, others not', async () => {
  const { isAllowedOrigin } = await import('../server/index.js')
  assert.equal(isAllowedOrigin('http://localhost:5173'), true)
  assert.equal(isAllowedOrigin('http://127.0.0.1:3091'), true)
  assert.equal(isAllowedOrigin('https://bloodfang-anime.web.app'), true)
  assert.equal(isAllowedOrigin('https://localhost:5173'), false)
  assert.equal(isAllowedOrigin('http://localhost.evil.io'), false)
  assert.equal(isAllowedOrigin('https://evil.example'), false)
})

test('demo mode: the Apple test-stream host is allowed in the relay', async () => {
  const { proxyHostAllowed } = await import('../server/index.js')
  assert.equal(proxyHostAllowed('devstreaming-cdn.apple.com'), true)
  assert.equal(proxyHostAllowed('r1.googlevideo.com'), true)
  assert.equal(proxyHostAllowed('apple.com'), false)
  assert.equal(proxyHostAllowed('example.com'), false)
})

test('dev mode: rate limits are off by default (25 stream calls, no 429)', async () => {
  for (let i = 0; i < 25; i++) {
    const res = await fetch(base + '/api/stream?anilist=21&ep=1')
    assert.equal(res.status, 200, `request ${i + 1}`)
    await res.arrayBuffer()
  }
})
