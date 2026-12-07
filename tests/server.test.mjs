// Route tests for server/index.js — runs OFFLINE.
// Imports the exported Express app (no port 3001), listens on a random free port,
// and stubs fetch() so every AniList GraphQL call gets a hand-made fixture shaped
// like AniList's reply. Any other outbound request fails the test, so a run can
// never hit AniList's rate limit or a third-party video source.
//
// Not covered here (they go through Consumet's own HTTP client, not fetch):
// /api/trending, /api/popular and the no-filter /api/search fallback. The live
// smoke script (npm run smoke) covers those against the real AniList.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const HAS_BUILD = fs.existsSync(path.join(ROOT, 'dist', 'index.html'))

// ── AniList fixtures ──────────────────────────────────────────────────────────
const card = (id, type = 'ANIME', extra = {}) => ({
  id,
  idMal: id,
  type,
  title: { romaji: `Title ${id}`, english: null, userPreferred: `Title ${id}` },
  coverImage: { extraLarge: `https://img.example/${id}-xl.jpg`, large: `https://img.example/${id}.jpg` },
  averageScore: 80,
  episodes: 12,
  format: 'TV',
  startDate: { year: 2020 },
  ...extra,
})

const META = {
  21: {
    Media: {
      ...card(21),
      title: { romaji: 'ONE PIECE', english: 'ONE PIECE', userPreferred: 'ONE PIECE', native: 'ONE PIECE' },
      bannerImage: 'https://img.example/21-banner.jpg',
      description: 'Pirates.',
      genres: ['Action', 'Adventure'],
      episodes: null,
      duration: 24,
      status: 'RELEASING',
      startDate: { year: 1999 },
      nextAiringEpisode: { episode: 1181 },
      trailer: { id: 'abc', site: 'dailymotion', thumbnail: 't.jpg' }, // not YouTube → hidden
      characters: { edges: [{ role: 'MAIN', node: { name: { full: 'Monkey D. Luffy' }, image: { large: 'l.jpg' } } }] },
      relations: {
        edges: [
          { relationType: 'SIDE_STORY', node: card(100) },
          { relationType: 'ADAPTATION', node: card(101, 'MANGA') }, // manga → filtered out
        ],
      },
      recommendations: { nodes: [{ mediaRecommendation: card(200) }, { mediaRecommendation: card(201, 'MANGA') }, { mediaRecommendation: null }] },
    },
    lastAired: { airingSchedules: [{ episode: 1180 }] },
  },
  // Episode list fails for this id (see EPISODES) — the page must still load.
  5114: {
    Media: {
      ...card(5114, 'ANIME', { episodes: 64, format: 'TV' }),
      title: { romaji: 'FMA:B', english: null, userPreferred: 'FMA:B', native: null },
      status: 'FINISHED',
      nextAiringEpisode: null,
      trailer: { id: 'yt1', site: 'youtube', thumbnail: 'y.jpg' },
      characters: { edges: [] },
      relations: { edges: [] },
      recommendations: { nodes: [] },
    },
    lastAired: { airingSchedules: [] },
  },
}
const EPISODES = {
  21: { episodes: null, streamingEpisodes: [{ title: 'Episode 1', thumbnail: 'e1.jpg', url: 'https://cr.example/1', site: 'Crunchyroll' }, { title: 'Episode 2', thumbnail: 'e2.jpg', url: 'https://cr.example/2', site: 'Crunchyroll' }] },
}

const calls = [] // every outbound AniList request body (parsed)
const unexpected = [] // anything that is not AniList or our own test server

function anilistReply(body) {
  const { query, variables } = body
  const json = (data, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
  if (/Page\(page:\$page/.test(query)) {
    // search
    const media = [card(20, 'ANIME', { title: { romaji: 'NARUTO', english: 'Naruto', userPreferred: 'NARUTO' }, genres: ['Action'] }), card(1735)]
    return json({ data: { Page: { pageInfo: { hasNextPage: true, currentPage: variables.page }, media } } })
  }
  if (/lastAired:/.test(query)) {
    const data = META[variables.id]
    return data ? json({ data }) : json({ errors: [{ message: 'Not Found.', status: 404 }], data: { Media: null } }, 404)
  }
  if (/streamingEpisodes\{title thumbnail url site\}/.test(query)) {
    const media = EPISODES[variables.id]
    return media ? json({ data: { Media: media } }) : json({ errors: [{ message: 'boom' }] }, 500)
  }
  return json({ errors: [{ message: `fixture missing for query: ${query.slice(0, 60)}` }] }, 500)
}

let server
let base
const realFetch = globalThis.fetch

// Socket-level guard: Consumet/aniwatch use axios/undici, not global fetch, so
// the fetch stub alone can't prove "offline". Every TCP/TLS client socket goes
// through net.Socket#connect — record and refuse any that isn't loopback.
const realConnect = net.Socket.prototype.connect
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost', undefined])
const sockets = [] // non-loopback connect attempts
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
    if (url.startsWith('https://graphql.anilist.co')) {
      const body = JSON.parse(init.body)
      calls.push(body)
      return anilistReply(body)
    }
    if (base && url.startsWith(base)) return realFetch(input, init)
    unexpected.push(url)
    throw new Error(`test blocked an outbound request to ${url}`)
  }
  const { default: app } = await import('../server/index.js')
  assert.equal(typeof app.listen, 'function', 'server/index.js must export the Express app')
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve)
  })
  base = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  globalThis.fetch = realFetch
  net.Socket.prototype.connect = realConnect
  if (server) {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
})

const get = async (p) => {
  const res = await fetch(base + p)
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    // HTML
  }
  return { status: res.status, type: res.headers.get('content-type') || '', text, json }
}
const lastCall = () => calls[calls.length - 1]

test('importing the server does not start it on its own port', () => {
  // `before` got here through app.listen(0); a second listener on PORT would have
  // printed and kept the process alive. Nothing outbound happened during import.
  assert.deepEqual(unexpected, [])
})

test('GET /api/health', async () => {
  const r = await get('/api/health')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.resolver, 'anitaku')
})

test('GET /api/search?q=naruto maps AniList results to grid cards', async () => {
  const r = await get('/api/search?q=naruto')
  assert.equal(r.status, 200)
  assert.equal(r.json.currentPage, 1)
  assert.equal(r.json.hasNextPage, true)
  const [first] = r.json.results
  assert.deepEqual(first, {
    id: 20,
    malId: 20,
    title: { romaji: 'NARUTO', english: 'Naruto', userPreferred: 'NARUTO' },
    image: 'https://img.example/20-xl.jpg',
    rating: 80,
    totalEpisodes: 12,
    type: 'TV',
    releaseDate: 2020,
    genres: ['Action'],
  })
  const { query, variables } = lastCall()
  assert.equal(variables.search, 'naruto')
  assert.deepEqual(variables.sort, ['SEARCH_MATCH'], 'a text query sorts by relevance')
  assert.match(query, /isAdult:false/, 'adult titles are filtered by default')
})

test('GET /api/search splits genres from tags and maps the sort key', async () => {
  const r = await get('/api/search?genres=Action,Isekai&sort=score&page=2')
  assert.equal(r.status, 200)
  const { variables } = lastCall()
  assert.deepEqual(variables.genres, ['Action'])
  assert.deepEqual(variables.tags, ['Isekai'])
  assert.deepEqual(variables.sort, ['SCORE_DESC'])
  assert.equal(variables.page, 2)
  assert.equal(r.json.currentPage, 2)
})

test('GET /api/search advanced filters are upper-cased; adult=1 drops the isAdult filter', async () => {
  const r = await get('/api/search?year=2024&season=fall&format=tv&status=releasing&adult=1')
  assert.equal(r.status, 200)
  const { query, variables } = lastCall()
  assert.equal(variables.year, 2024)
  assert.equal(variables.season, 'FALL')
  assert.equal(variables.format, 'TV')
  assert.equal(variables.status, 'RELEASING')
  assert.deepEqual(variables.sort, ['POPULARITY_DESC'], 'no text and no sort → most popular')
  assert.doesNotMatch(query, /isAdult/)
})

test('GET /api/info/21 merges metadata + episodes (One Piece shape)', async () => {
  const r = await get('/api/info/21')
  assert.equal(r.status, 200)
  const j = r.json
  assert.equal(j.id, 21)
  assert.equal(j.totalEpisodes, null)
  assert.equal(j.nextAiringEpisode, 1181)
  assert.equal(j.lastAiredEpisode, 1180)
  assert.equal(j.type, 'TV')
  assert.equal(j.image, 'https://img.example/21-xl.jpg')
  assert.equal(j.cover, 'https://img.example/21-banner.jpg')
  assert.equal(j.trailer, null, 'non-YouTube trailers are hidden')
  assert.deepEqual(j.characters, [{ name: 'Monkey D. Luffy', image: 'l.jpg', role: 'MAIN' }])
  assert.deepEqual(j.related.map((x) => [x.id, x.relation]), [[100, 'SIDE_STORY']], 'manga relations are filtered out')
  assert.deepEqual(j.recommendations.map((x) => x.id), [200], 'manga/empty recommendations are filtered out')
  assert.deepEqual(
    j.streamingEpisodes.map((e) => [e.number, e.title, e.external]),
    [[1, 'Episode 1', true], [2, 'Episode 2', true]],
  )
  assert.equal(j.dubAvailable, null, 'dub check is deferred to /api/dub')
})

test('GET /api/info still loads when only the episode list fails', async () => {
  const r = await get('/api/info/5114')
  assert.equal(r.status, 200)
  assert.equal(r.json.totalEpisodes, 64)
  assert.deepEqual(r.json.streamingEpisodes, [])
  assert.deepEqual(r.json.trailer, { id: 'yt1', thumbnail: 'y.jpg' })
  assert.equal(r.json.lastAiredEpisode, null)
})

test('GET /api/info with an unknown id returns a clean 502 JSON error', async () => {
  const r = await get('/api/info/999999999')
  assert.equal(r.status, 502)
  assert.equal(r.json.error, 'AniList responded 404')
})

test('SPA fallback serves index.html for app routes but not for /api', { skip: !HAS_BUILD && 'no dist/ build' }, async () => {
  const page = await get('/anime/21?ep=1')
  assert.equal(page.status, 200)
  assert.match(page.type, /text\/html/)
  assert.match(page.text, /<div id="root">/)
  const api = await get('/api/does-not-exist')
  assert.equal(api.status, 404)
  assert.doesNotMatch(api.text, /<div id="root">/)
})

test('no request left the machine except stubbed AniList calls', () => {
  assert.deepEqual(unexpected, [])
  assert.deepEqual(sockets, [], 'no non-loopback TCP/TLS socket was opened (import or routes)')
  assert.ok(calls.length >= 5)
})

test('the socket guard really blocks an outbound connection (self-check)', async () => {
  const before = sockets.length
  const err = await new Promise((resolve) => {
    const s = net.connect({ host: '192.0.2.1', port: 443 }) // TEST-NET-1, never routed
    s.once('error', resolve)
    s.once('connect', () => resolve(null))
  })
  assert.match(String(err?.message), /test blocked a socket/)
  assert.equal(sockets.length, before + 1)
  sockets.length = before // keep the real record clean
})
