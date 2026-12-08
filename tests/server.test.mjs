// Route tests for server/index.js — runs OFFLINE.
// Imports the exported Express app (no port 3001), listens on a random free port,
// and stubs fetch() so every AniList GraphQL call gets a hand-made fixture shaped
// like AniList's reply. Any other outbound request fails the test, so a run can
// never hit AniList's rate limit or a third-party video source.
//
// Since 2026-12-08 (Consumet/aniwatch removed) every data route uses fetch, so
// trending, popular, the no-filter search and /api/dub are covered here too.
// Not covered: /api/stream and /api/proxy (third-party video sources). The live
// smoke script (npm run smoke) re-checks the main routes against real AniList.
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

// Home-feed media in AniList's raw shape (what fetchAniListFeed maps).
const FEED_MEDIA = [
  {
    id: 21, idMal: 21, status: 'RELEASING',
    title: { userPreferred: 'ONE PIECE', romaji: 'ONE PIECE', english: 'ONE PIECE', native: 'ワンピース' },
    genres: ['Action'], trailer: { id: 't1', site: 'youtube', thumbnail: 'https://img.example/t1.jpg' },
    description: 'Pirates.', format: 'TV', bannerImage: 'https://img.example/21-banner.jpg',
    coverImage: { extraLarge: 'https://img.example/21-xl.jpg', large: 'https://img.example/21-l.jpg', medium: null, color: '#e4a15d' },
    episodes: null, duration: 24, seasonYear: 1999, averageScore: 88,
  },
  {
    id: 5114, idMal: 5114, status: 'FINISHED',
    title: { userPreferred: 'FMA:B', romaji: 'FMA:B', english: null, native: null },
    genres: [], trailer: null, description: null, format: 'TV', bannerImage: null,
    coverImage: { extraLarge: null, large: 'https://img.example/5114-l.jpg', medium: 'm.jpg', color: null },
    episodes: 64, duration: 24, seasonYear: 2009, averageScore: 90,
  },
  {
    id: 7, idMal: null, status: 'SOMETHING_NEW',
    title: { userPreferred: 'X', romaji: 'X', english: null, native: null },
    genres: [], trailer: null, description: null, format: 'MOVIE', bannerImage: null,
    coverImage: { extraLarge: null, large: null, medium: 'https://img.example/7-m.jpg', color: null },
    episodes: 1, duration: 90, seasonYear: null, averageScore: null,
  },
]

const calls = [] // every outbound AniList request body (parsed)
const unexpected = [] // anything that is not AniList or our own test server

function anilistReply(body) {
  const { query, variables } = body
  const json = (data, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
  if (/perPage:\$size/.test(query)) {
    // home feed (trending / popular / no-filter search) — must be checked before search
    if (variables.page === 99) return json({ errors: [{ message: 'down' }] }, 500)
    if (variables.page === 98) return json({ data: {} })
    return json({ data: { Page: { pageInfo: { currentPage: variables.page, hasNextPage: true }, media: FEED_MEDIA } } })
  }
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

test('GET /api/trending maps AniList to the old Consumet card shape', async () => {
  const r = await get('/api/trending')
  assert.equal(r.status, 200)
  assert.equal(r.json.currentPage, 1)
  assert.equal(r.json.hasNextPage, true)
  const { query, variables } = lastCall()
  assert.deepEqual(variables, { page: 1, size: 24, sort: ['TRENDING_DESC', 'POPULARITY_DESC'] })
  assert.match(query, /isAdult:false/)
  const [op, fma, x] = r.json.results
  assert.deepEqual(op, {
    id: '21', // string ids, as Consumet returned them
    malId: 21,
    title: { romaji: 'ONE PIECE', english: 'ONE PIECE', native: 'ワンピース', userPreferred: 'ONE PIECE' },
    image: 'https://img.example/21-xl.jpg',
    imageHash: 'hash',
    trailer: { id: 't1', site: 'youtube', thumbnail: 'https://img.example/t1.jpg', thumbnailHash: 'hash' },
    description: 'Pirates.',
    status: 'Ongoing',
    cover: 'https://img.example/21-banner.jpg',
    coverHash: 'hash',
    rating: 88,
    releaseDate: 1999,
    color: '#e4a15d',
    genres: ['Action'],
    totalEpisodes: null, // null stays null (no total for a long runner)
    duration: 24,
    type: 'TV',
  })
  assert.equal(fma.status, 'Completed')
  assert.equal(fma.image, 'https://img.example/5114-l.jpg', 'falls back to the large cover')
  assert.equal(fma.cover, 'https://img.example/5114-l.jpg', 'no banner → cover image')
  assert.equal(fma.totalEpisodes, 64)
  assert.equal(x.status, 'Unknown', 'unmapped status word')
  assert.equal(x.image, 'https://img.example/7-m.jpg', 'falls back to the medium cover')
})

test('GET /api/trending is cached per page (no second AniList call)', async () => {
  const n = calls.length
  const r = await get('/api/trending')
  assert.equal(r.status, 200)
  assert.equal(calls.length, n)
})

test('GET /api/popular?page=2 sorts by popularity', async () => {
  const r = await get('/api/popular?page=2')
  assert.equal(r.status, 200)
  assert.equal(r.json.currentPage, 2)
  assert.deepEqual(lastCall().variables, { page: 2, size: 24, sort: ['POPULARITY_DESC'] })
})

test('GET /api/search with no filters falls back to the trending feed', async () => {
  const r = await get('/api/search?page=3')
  assert.equal(r.status, 200)
  assert.equal(r.json.currentPage, 3)
  assert.deepEqual(lastCall().variables.sort, ['TRENDING_DESC', 'POPULARITY_DESC'])
})

test('feed errors become a clean 502 JSON error', async () => {
  const down = await get('/api/trending?page=99')
  assert.equal(down.status, 502)
  assert.equal(down.json.error, 'AniList responded 500')
  const empty = await get('/api/popular?page=98')
  assert.equal(empty.status, 502)
  assert.equal(empty.json.error, 'AniList returned no page')
})

test('GET /api/dub/:id answers null without any outbound call', async () => {
  const n = calls.length
  const r = await get('/api/dub/21?title=ONE%20PIECE')
  assert.equal(r.status, 200)
  assert.deepEqual(r.json, { dubAvailable: null })
  assert.equal(calls.length, n)
})

test('GET /api/probe is gone (404, no SPA page)', async () => {
  const r = await get('/api/probe')
  assert.equal(r.status, 404)
  assert.doesNotMatch(r.text, /<div id="root">/)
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
