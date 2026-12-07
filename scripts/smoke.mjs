// BloodFang smoke test — starts the real server on a scratch port, checks the
// main API routes + the built app, then stops the server.
//
//   npm run smoke                 (port 3091)
//   npm run smoke -- --port 3095
//
// Uses only Node built-ins. Makes about 6 real AniList calls per run (AniList
// allows 30/min), and never calls /api/stream or /api/proxy (third-party video
// sources). The app checks (/, deep link, PWA files) need a build in dist/;
// without one they are reported as SKIP.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const RESERVED = new Set([3001, 5173]) // the user's normal prod/dev ports

const argPort = process.argv.indexOf('--port')
const PORT = Number(argPort > -1 ? process.argv[argPort + 1] : process.env.SMOKE_PORT || 3091)
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535 || RESERVED.has(PORT)) {
  console.error(`smoke: refusing port ${PORT} (use a free scratch port, not 3001/5173)`)
  process.exit(2)
}
const BASE = `http://localhost:${PORT}`
const HAS_BUILD = fs.existsSync(path.join(ROOT, 'dist', 'index.html'))

function portInUse(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host: '127.0.0.1' })
    sock.once('connect', () => (sock.destroy(), resolve(true)))
    sock.once('error', () => resolve(false))
  })
}

async function get(p, timeoutMs = 25000) {
  const t0 = Date.now()
  const res = await fetch(BASE + p, { signal: AbortSignal.timeout(timeoutMs) })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    // not JSON (HTML / JS) — fine
  }
  return { status: res.status, text, json, ms: Date.now() - t0, type: res.headers.get('content-type') || '' }
}

const nonEmpty = (r) => Array.isArray(r.json?.results) && r.json.results.length > 0
const isHtml = (r) => r.type.includes('text/html') && r.text.includes('<div id="root">')

// [path, expectation(r) -> true | error string, needsBuild]
const CHECKS = [
  ['/api/health', (r) => r.status === 200 && r.json?.ok === true],
  ['/api/trending', (r) => r.status === 200 && nonEmpty(r) && r.json.currentPage === 1],
  ['/api/popular', (r) => r.status === 200 && nonEmpty(r)],
  [
    '/api/search?q=naruto',
    (r) => r.status === 200 && nonEmpty(r) && r.json.results.some((a) => /naruto/i.test(JSON.stringify(a.title))),
  ],
  ['/api/search?genres=Action&sort=SCORE_DESC', (r) => r.status === 200 && nonEmpty(r)],
  [
    '/api/info/21',
    (r) =>
      r.status === 200 &&
      String(r.json?.id) === '21' &&
      Number(r.json?.lastAiredEpisode) >= 1000 ||
      `One Piece lastAiredEpisode=${r.json?.lastAiredEpisode}`,
  ],
  // bad id must fail cleanly with a JSON error, not hang or crash
  ['/api/info/999999999', (r) => (r.status >= 400 && typeof r.json?.error === 'string') || `status ${r.status}`],
  ['/', isHtml, true],
  ['/anime/21?ep=1', isHtml, true],
  ['/sw.js', (r) => r.status === 200 && r.text.includes('BloodFang'), true],
  ['/manifest.webmanifest', (r) => r.status === 200 && r.json?.name === 'BloodFang', true],
  ['ASSET', null, true], // main JS bundle referenced by index.html
]

async function main() {
  if (await portInUse(PORT)) {
    console.error(`smoke: port ${PORT} is already in use — pick another with --port`)
    process.exit(2)
  }

  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  server.stdout.on('data', (d) => (log += d))
  server.stderr.on('data', (d) => (log += d))
  const stop = () => {
    if (server.exitCode === null) server.kill()
  }
  process.on('SIGINT', () => (stop(), process.exit(130)))

  let failed = 0
  let passed = 0
  let skipped = 0
  try {
    // wait for the server (up to 30 s)
    const deadline = Date.now() + 30000
    for (;;) {
      if (server.exitCode !== null) throw new Error(`server exited early (code ${server.exitCode})\n${log}`)
      try {
        if ((await get('/api/health', 2000)).status === 200) break
      } catch {
        // not up yet
      }
      if (Date.now() > deadline) throw new Error(`server did not answer on ${BASE} within 30 s\n${log}`)
      await new Promise((r) => setTimeout(r, 300))
    }
    console.log(`smoke: server up on ${BASE} (build in dist/: ${HAS_BUILD ? 'yes' : 'no'})`)

    for (const [p, expect, needsBuild] of CHECKS) {
      if (needsBuild && !HAS_BUILD) {
        skipped++
        console.log(`SKIP  ${p}  (no dist/ build)`)
        continue
      }
      let target = p
      let check = expect
      if (p === 'ASSET') {
        const html = (await get('/')).text
        target = html.match(/\/assets\/index-[^"]+\.js/)?.[0]
        if (!target) {
          failed++
          console.log('FAIL  ASSET  (no /assets/index-*.js in index.html)')
          continue
        }
        check = (r) => r.status === 200 && r.type.includes('javascript')
      }
      try {
        const r = await get(target)
        const verdict = check(r)
        if (verdict === true) {
          passed++
          console.log(`PASS  ${target}  ${r.status}  ${r.ms} ms`)
        } else {
          failed++
          const why = typeof verdict === 'string' ? verdict : `status ${r.status}`
          console.log(`FAIL  ${target}  ${why}  body: ${r.text.slice(0, 160).replace(/\s+/g, ' ')}`)
        }
      } catch (err) {
        failed++
        console.log(`FAIL  ${target}  ${err?.message || err}`)
      }
    }
  } catch (err) {
    failed++
    console.error(`FAIL  startup  ${err?.message || err}`)
  } finally {
    stop()
  }

  const errLines = log.split('\n').filter((l) => /error|exception/i.test(l) && !/AniList responded 404/.test(l))
  if (errLines.length) {
    console.log(`server log — ${errLines.length} unexpected error line(s):\n  ${errLines.join('\n  ')}`)
  }
  console.log(`\nsmoke: ${passed} passed, ${failed} failed, ${skipped} skipped`)
  process.exit(failed ? 1 : 0)
}

main()
