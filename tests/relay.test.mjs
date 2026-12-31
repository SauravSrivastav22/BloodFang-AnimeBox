// Relay lock-down tests for server/index.js in PRODUCTION mode, OFFLINE.
// Covers: CORS origin allowlist, per-IP rate limits (/api/stream, other /api,
// /api/health exempt), the /api/proxy host allowlist, redirect re-checks, the
// Referer allowlist and the concurrent-relay cap.
// node --test runs each file in its own process, so these env vars stay here.
// NODE_ENV=production also turns on trust proxy (1) and the rate limits.
// fetch is stubbed (googlevideo fixtures); any other host or socket fails.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'

process.env.NODE_ENV = 'production'
delete process.env.STREAM_DEMO
delete process.env.RATE_LIMIT
delete process.env.ALLOWED_ORIGINS
delete process.env.TRUST_PROXY

const realFetch = globalThis.fetch
const realConnect = net.Socket.prototype.connect
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost', undefined])
const sockets = []
const unexpected = []
const upstreamCalls = [] // { url, headers }
const hangs = [] // controllers for never-ending bodies
let server
let base
let mod

net.Socket.prototype.connect = function (...args) {
  const opts = typeof args[0] === 'object' && args[0] !== null ? (Array.isArray(args[0]) ? args[0][0] : args[0]) : { port: args[0], host: typeof args[1] === 'string' ? args[1] : undefined }
  if (!opts?.path && !LOOPBACK.has(opts?.host)) {
    sockets.push(`${opts?.host}:${opts?.port}`)
    process.nextTick(() => this.destroy(new Error(`test blocked a socket to ${opts?.host}:${opts?.port}`)))
    return this
  }
  return realConnect.apply(this, args)
}

// Upstream fixtures on *.googlevideo.com
function upstream(url, init) {
  const u = new URL(url)
  upstreamCalls.push({ url, headers: { ...(init?.headers || {}) }, redirect: init?.redirect })
  const redirect = (to) => new Response(null, { status: 302, headers: { location: to } })
  switch (u.pathname) {
    case '/ok':
      return new Response('VIDEO', { status: 200, headers: { 'content-type': 'video/mp4', 'accept-ranges': 'bytes' } })
    case '/range':
      return new Response('VI', { status: 206, headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-1/5' } })
    case '/to-good':
      return redirect('https://r2.googlevideo.com/ok')
    case '/to-relative':
      return redirect('/ok')
    case '/to-evil':
      return redirect('https://example.com/steal')
    case '/to-http':
      return redirect('http://r3.googlevideo.com/ok')
    case '/to-private':
      return redirect('https://127.0.0.1/admin')
    case '/loop':
      return redirect(`https://r1.googlevideo.com/loop?n=${Number(u.searchParams.get('n') || 0) + 1}`)
    case '/list.m3u8':
      return new Response('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\nseg1.ts\nhttps://other.example/seg2.ts\n', {
        status: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      })
    case '/hang': {
      let ctl
      const body = new ReadableStream({ start: (c) => { ctl = c; c.enqueue(new TextEncoder().encode('x')) } })
      hangs.push(ctl)
      init?.signal?.addEventListener('abort', () => { try { ctl.error(new Error('aborted')) } catch { /* closed */ } })
      return new Response(body, { status: 200, headers: { 'content-type': 'video/mp4' } })
    }
    default:
      return new Response('nope', { status: 404 })
  }
}

before(async () => {
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url
    if (base && url.startsWith(base)) return realFetch(input, init)
    const host = new URL(url).hostname
    if (host === 'googlevideo.com' || host.endsWith('.googlevideo.com')) return upstream(url, init)
    unexpected.push(url)
    throw new Error(`test blocked an outbound request to ${url}`)
  }
  mod = await import('../server/index.js')
  await new Promise((resolve) => {
    server = mod.default.listen(0, '127.0.0.1', resolve)
  })
  base = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  for (const c of hangs) { try { c.close() } catch { /* already closed */ } }
  globalThis.fetch = realFetch
  net.Socket.prototype.connect = realConnect
  if (server) {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
})

// Raw http so Origin / X-Forwarded-For are sent exactly as given.
function req(path, headers = {}, { keepOpen = false } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.get(base + path, { headers, agent: false }, (res) => {
      if (keepOpen) return resolve({ status: res.status, res, req: r, headers: res.headers, statusCode: res.statusCode })
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (d) => (body += d))
      res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body }))
    })
    r.on('error', reject)
  })
}
const json = (r) => JSON.parse(r.body)
const proxy = (url, extra = '') => `/api/proxy?url=${encodeURIComponent(url)}${extra}`
// Each test uses its own client IP (trust proxy = 1 in production), so the
// per-IP rate-limit buckets don't leak between tests.
let ipN = 0
const freshIp = () => ({ 'X-Forwarded-For': `198.51.100.${++ipN}` })

const LIVE = 'https://bloodfang-anime.web.app'
const LIVE2 = 'https://bloodfang-anime.firebaseapp.com'

// ── isAllowedOrigin / proxyHostAllowed (pure exports) ─────────────────────────
test('isAllowedOrigin (production): only the 2 live origins', () => {
  assert.equal(mod.isAllowedOrigin(LIVE), true)
  assert.equal(mod.isAllowedOrigin(LIVE2), true)
  for (const o of [
    'http://localhost:5173', // local origins are refused in production
    'http://127.0.0.1:3091',
    'http://bloodfang-anime.web.app', // http, not https
    'https://bloodfang-anime.web.app.evil.io',
    'https://evil-bloodfang-anime.web.app',
    'https://bloodfang-anime.web.app/', // trailing slash: browsers never send it
    'null',
    '',
    undefined,
  ]) {
    assert.equal(mod.isAllowedOrigin(o), false, String(o))
  }
})

test('proxyHostAllowed: googlevideo.com and its subdomains only (no demo host)', () => {
  for (const h of ['googlevideo.com', 'r1---sn-abc.googlevideo.com', 'R1.GOOGLEVIDEO.COM', 'rr1---sn-jugan-itqd.googlevideo.com' /* real node seen 12-31 */]) assert.equal(mod.proxyHostAllowed(h), true, h)
  for (const h of [
    'evilgooglevideo.com',
    'googlevideo.com.evil.io',
    'googlevideo.co',
    'blogger.com',
    'anitaku.io',
    'devstreaming-cdn.apple.com', // only with STREAM_DEMO=1
    'example.com',
    '127.0.0.1',
    'localhost',
    '',
    undefined,
  ]) {
    assert.equal(mod.proxyHostAllowed(h), false, String(h))
  }
})

// ── CORS ──────────────────────────────────────────────────────────────────────
test('CORS: live origin gets ACAO + exposed range headers; evil/local/none get no ACAO', async () => {
  const live = await req('/api/health', { Origin: LIVE })
  assert.equal(live.statusCode, 200)
  assert.equal(live.headers['access-control-allow-origin'], LIVE)
  assert.match(live.headers['access-control-expose-headers'] || '', /Content-Range/)
  assert.match(live.headers['access-control-expose-headers'] || '', /Accept-Ranges/)
  for (const o of ['https://evil.example', 'http://localhost:5173', 'null']) {
    const r = await req('/api/health', { Origin: o })
    assert.equal(r.statusCode, 200, o) // request still served (same-origin/curl style), just no CORS grant
    assert.equal(r.headers['access-control-allow-origin'], undefined, o)
  }
  const none = await req('/api/health')
  assert.equal(none.headers['access-control-allow-origin'], undefined)
})

test('CORS: /api/proxy no longer sends ACAO:* (evil origin gets nothing)', async () => {
  const evil = await req(proxy('https://r1.googlevideo.com/ok'), { Origin: 'https://evil.example', ...freshIp() })
  assert.equal(evil.statusCode, 200)
  assert.equal(evil.headers['access-control-allow-origin'], undefined)
  const live = await req(proxy('https://r1.googlevideo.com/ok'), { Origin: LIVE, ...freshIp() })
  assert.equal(live.headers['access-control-allow-origin'], LIVE)
})

test('CORS: preflight from the live origin allows GET/HEAD only', async () => {
  const r = await new Promise((resolve, reject) => {
    const q = http.request(base + '/api/proxy', { method: 'OPTIONS', agent: false, headers: { Origin: LIVE, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'range' } }, (res) => {
      res.resume()
      res.on('end', () => resolve(res))
    })
    q.on('error', reject)
    q.end()
  })
  assert.ok(r.statusCode === 204 || r.statusCode === 200, String(r.statusCode))
  assert.equal(r.headers['access-control-allow-origin'], LIVE)
  assert.match(r.headers['access-control-allow-methods'] || '', /GET/)
  assert.doesNotMatch(r.headers['access-control-allow-methods'] || '', /POST|PUT|DELETE|PATCH/)
})

// ── Rate limits ───────────────────────────────────────────────────────────────
test('rate limit: /api/stream allows 20/min per IP, the 21st gets 429 JSON + Retry-After', async () => {
  const ip = freshIp()
  for (let i = 1; i <= 20; i++) {
    const r = await req('/api/stream', ip) // missing params: answered locally, no upstream call
    assert.equal(r.statusCode, 200, `request ${i}`)
  }
  const r = await req('/api/stream', ip)
  assert.equal(r.statusCode, 429)
  assert.match(json(r).error, /Too many requests/)
  const retry = Number(r.headers['retry-after'])
  assert.ok(Number.isInteger(retry) && retry >= 1 && retry <= 60, String(r.headers['retry-after']))
  // another client is not affected
  assert.equal((await req('/api/stream', freshIp())).statusCode, 200)
})

test('rate limit: other /api routes allow 120/min per IP; /api/health is exempt', async () => {
  const ip = freshIp()
  for (let i = 1; i <= 120; i++) assert.equal((await req('/api/dub/1', ip)).statusCode !== 429, true, `request ${i}`)
  assert.equal((await req('/api/dub/1', ip)).statusCode, 429)
  for (let i = 0; i < 5; i++) assert.equal((await req('/api/health', ip)).statusCode, 200)
})

test('rate limit: /api/stream hits do not spend the general /api budget', async () => {
  const ip = freshIp()
  for (let i = 0; i < 20; i++) await req('/api/stream', ip)
  assert.equal((await req('/api/dub/1', ip)).statusCode !== 429, true)
})

test('rateLimiter (unit): fixed window resets lazily; separate instances keep separate counts', async () => {
  const lim = mod.rateLimiter(2, 50)
  const run = (ip) =>
    new Promise((resolve) => {
      const res = {
        headers: {},
        setHeader(k, v) { this.headers[k] = v },
        status(c) { this.code = c; return this },
        json() { resolve({ blocked: true, code: this.code, retry: this.headers['Retry-After'] }) },
      }
      lim({ ip }, res, () => resolve({ blocked: false }))
    })
  assert.equal((await run('a')).blocked, false)
  assert.equal((await run('a')).blocked, false)
  const third = await run('a')
  assert.equal(third.blocked, true)
  assert.equal(third.code, 429)
  assert.equal(third.retry, '1')
  assert.equal((await run('b')).blocked, false)
  await new Promise((r) => setTimeout(r, 60))
  assert.equal((await run('a')).blocked, false)
})

// ── /api/proxy allowlist ──────────────────────────────────────────────────────
test('proxy: allowed googlevideo URL streams through with range headers', async () => {
  const r = await req(proxy('https://r1.googlevideo.com/ok'), freshIp())
  assert.equal(r.statusCode, 200)
  assert.equal(r.body, 'VIDEO')
  assert.equal(r.headers['content-type'], 'video/mp4')
  const p = await req(proxy('https://r1.googlevideo.com/range'), { Range: 'bytes=0-1', ...freshIp() })
  assert.equal(p.statusCode, 206)
  assert.equal(p.headers['content-range'], 'bytes 0-1/5')
  assert.equal(upstreamCalls.at(-1).headers.Range, 'bytes=0-1')
  assert.equal(upstreamCalls.at(-1).redirect, 'manual')
})

test('proxy: disallowed targets -> 403 "url not allowed" and no upstream call', async () => {
  const before = upstreamCalls.length
  for (const u of [
    'https://example.com/x',
    'http://r1.googlevideo.com/ok',
    'https://googlevideo.com.evil.io/ok',
    'https://evilgooglevideo.com/ok',
    'https://devstreaming-cdn.apple.com/x.m3u8',
    'https://127.0.0.1/x',
    'https://169.254.169.254/latest/meta-data',
    'https://[::1]/x',
    'file:///etc/passwd',
    'ftp://r1.googlevideo.com/x',
  ]) {
    const r = await req(proxy(u), freshIp())
    assert.equal(r.statusCode, 403, u)
    assert.equal(json(r).error, 'url not allowed', u)
  }
  assert.equal(upstreamCalls.length, before)
  assert.deepEqual(unexpected, [])
})

test('proxy: missing or junk url -> 400', async () => {
  assert.equal((await req('/api/proxy', freshIp())).statusCode, 400)
  assert.equal((await req('/api/proxy?url=not%20a%20url', freshIp())).statusCode, 400)
})

test('proxy: redirects are re-checked on every hop', async () => {
  const good = await req(proxy('https://r1.googlevideo.com/to-good'), freshIp())
  assert.equal(good.statusCode, 200)
  assert.equal(good.body, 'VIDEO')
  assert.equal((await req(proxy('https://r1.googlevideo.com/to-relative'), freshIp())).body, 'VIDEO')
  for (const p of ['/to-evil', '/to-http', '/to-private']) {
    const r = await req(proxy('https://r1.googlevideo.com' + p), freshIp())
    assert.equal(r.statusCode, 403, p)
    assert.equal(json(r).error, 'url not allowed', p)
  }
  assert.deepEqual(unexpected, [], 'no request ever left for example.com / 127.0.0.1')
  const loop = await req(proxy('https://r1.googlevideo.com/loop'), freshIp())
  assert.equal(loop.statusCode, 502)
  assert.equal(json(loop).error, 'too many redirects')
  const loopCalls = upstreamCalls.filter((c) => c.url.includes('/loop'))
  assert.equal(loopCalls.length, 6, 'first request + 5 redirects, then stop')
})

test('proxy: playlist URIs are rewritten through the relay (keys + segments)', async () => {
  const r = await req(proxy('https://r1.googlevideo.com/list.m3u8'), freshIp())
  assert.equal(r.statusCode, 200)
  const lines = r.body.split('\n')
  assert.match(lines[1], /URI="\/api\/proxy\?url=https%3A%2F%2Fr1\.googlevideo\.com%2Fkey\.bin"/)
  assert.equal(lines[2], '/api/proxy?url=https%3A%2F%2Fr1.googlevideo.com%2Fseg1.ts')
  // A segment on another host is rewritten too, and then refused when fetched.
  assert.match(lines[3], /^\/api\/proxy\?url=https%3A%2F%2Fother\.example/)
  assert.equal((await req(lines[3], freshIp())).statusCode, 403)
})

test('proxy: Referer forwarded only for https anitaku/blogger/googlevideo', async () => {
  const sent = async (ref) => {
    await req(proxy('https://r1.googlevideo.com/ok', `&ref=${encodeURIComponent(ref)}`), freshIp())
    return upstreamCalls.at(-1).headers
  }
  let h = await sent('https://anitaku.io/watch/x')
  assert.equal(h.Referer, 'https://anitaku.io/watch/x')
  assert.equal(h.Origin, 'https://anitaku.io')
  assert.equal((await sent('https://www.blogger.com/video.g?x')).Referer, 'https://www.blogger.com/video.g?x')
  for (const bad of ['https://evil.example/', 'http://anitaku.io/', 'https://anitaku.io.evil.io/', 'javascript:alert(1)', 'junk']) {
    h = await sent(bad)
    assert.equal(h.Referer, undefined, bad)
    assert.equal(h.Origin, undefined, bad)
  }
})

// ── Concurrent relays ─────────────────────────────────────────────────────────
test('proxy: max 6 relays at once per IP; a closed one frees its slot', async () => {
  const ip = freshIp()
  const open = []
  for (let i = 0; i < 6; i++) {
    const r = await req(proxy(`https://r1.googlevideo.com/hang?i=${i}`), ip, { keepOpen: true })
    assert.equal(r.statusCode, 200, `relay ${i}`)
    open.push(r)
  }
  const seventh = await req(proxy('https://r1.googlevideo.com/ok'), ip)
  assert.equal(seventh.statusCode, 429)
  assert.match(json(seventh).error, /Too many videos/)
  assert.equal(seventh.headers['retry-after'], '5')
  // another IP still gets through
  assert.equal((await req(proxy('https://r1.googlevideo.com/ok'), freshIp())).statusCode, 200)
  // close one (like a seek dropping the connection) -> a slot frees up
  open[0].req.destroy()
  await new Promise((r) => setTimeout(r, 150))
  assert.equal((await req(proxy('https://r1.googlevideo.com/ok'), ip)).statusCode, 200)
  for (const o of open.slice(1)) o.req.destroy()
  await new Promise((r) => setTimeout(r, 150))
  // all released: 6 more fit again
  const again = []
  for (let i = 0; i < 6; i++) {
    const r = await req(proxy(`https://r1.googlevideo.com/hang?j=${i}`), ip, { keepOpen: true })
    assert.equal(r.statusCode, 200, `again ${i}`)
    again.push(r)
  }
  for (const o of again) o.req.destroy()
  await new Promise((r) => setTimeout(r, 150))
})

test('proxy: max 30 relays in total across IPs', async () => {
  const open = []
  for (let i = 0; i < 30; i++) {
    const ip = { 'X-Forwarded-For': `203.0.113.${Math.floor(i / 5) + 1}` }
    const r = await req(proxy(`https://r1.googlevideo.com/hang?t=${i}`), ip, { keepOpen: true })
    assert.equal(r.statusCode, 200, `relay ${i}`)
    open.push(r)
  }
  const extra = await req(proxy('https://r1.googlevideo.com/ok'), freshIp())
  assert.equal(extra.statusCode, 429)
  for (const o of open) o.req.destroy()
  await new Promise((r) => setTimeout(r, 200))
  assert.equal((await req(proxy('https://r1.googlevideo.com/ok'), freshIp())).statusCode, 200)
})

test('proxy: a refused (403) or failed relay does not leak a slot', async () => {
  const ip = freshIp()
  for (let i = 0; i < 10; i++) await req(proxy('https://r1.googlevideo.com/to-evil'), ip)
  for (let i = 0; i < 10; i++) await req(proxy('https://r1.googlevideo.com/loop'), ip)
  const open = []
  for (let i = 0; i < 6; i++) {
    const r = await req(proxy(`https://r1.googlevideo.com/hang?k=${i}`), ip, { keepOpen: true })
    assert.equal(r.statusCode, 200, `relay ${i}`)
    open.push(r)
  }
  for (const o of open) o.req.destroy()
  await new Promise((r) => setTimeout(r, 150))
})

test('no outbound request or socket left the machine', () => {
  assert.deepEqual(unexpected, [])
  assert.deepEqual(sockets, [])
})
