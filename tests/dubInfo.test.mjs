// Unit tests for src/dubInfo.js (the "Dub not available" notice) — OFFLINE.
// fetch is stubbed for the two public dub lists (AniSchedule + MAL-Dubs); any
// other URL fails the test. localStorage is an in-memory fake. dubInfo.js keeps
// its loaded data in a module variable, so each scenario imports a FRESH copy
// (`../src/dubInfo.js?case=N`).
import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'

const SCHEDULE_URL = 'https://raw.githubusercontent.com/RockinChaos/AniSchedule/master/raw/dub-schedule.json'
const TITLES_URL = 'https://raw.githubusercontent.com/MAL-Dubs/MAL-Dubs/main/data/dubInfo.json'
const CACHE_KEY = 'bloodfang:dubdata:v1'
const HOUR = 60 * 60 * 1000

// ── fakes ─────────────────────────────────────────────────────────────────────
const store = new Map()
const fakeStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
}
const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage') // never read the value (Node warns)
Object.defineProperty(globalThis, 'localStorage', { value: fakeStorage, configurable: true, writable: true })

const realFetch = globalThis.fetch
let fetched = [] // URLs requested
let lists // what the stub serves; tests change it
let failNext = 0 // number of upcoming list requests that should fail with 500
globalThis.fetch = async (url) => {
  fetched.push(String(url))
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
  if (url === SCHEDULE_URL || url === TITLES_URL) {
    if (failNext > 0) {
      failNext--
      return json({ error: 'down' }, 500)
    }
    return json(url === SCHEDULE_URL ? lists.schedule : lists.titles)
  }
  throw new Error(`test blocked an outbound request to ${url}`)
}

after(() => {
  globalThis.fetch = realFetch
  if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage)
  else delete globalThis.localStorage
})

// AniSchedule entry: { media: { media: { id } }, episodeNumber, episodeDate }
const airing = (id, next, date) => ({ media: { media: { id } }, episodeNumber: next, episodeDate: date })
const past = () => new Date(Date.now() - HOUR).toISOString()
const future = () => new Date(Date.now() + 24 * HOUR).toISOString()

let n = 0
const fresh = () => import(`../src/dubInfo.js?case=${++n}`)

beforeEach(() => {
  store.clear()
  fetched = []
  failNext = 0
  lists = { schedule: [], titles: { dubbed: [20, 5114] } }
})

// ── per-title answer (MAL-Dubs) ───────────────────────────────────────────────
test('title in the MAL-Dubs list → null (a dub may exist)', async () => {
  const { findDubGap } = await fresh()
  assert.equal(await findDubGap({ anilistId: 20, malId: 20, episode: 1 }), null)
})

test('title missing from the MAL-Dubs list → { kind: "title" }', async () => {
  const { findDubGap } = await fresh()
  assert.deepEqual(await findDubGap({ anilistId: 99, malId: 99, episode: 1 }), { kind: 'title' })
})

test('MAL id as a string still matches', async () => {
  const { findDubGap } = await fresh()
  assert.equal(await findDubGap({ anilistId: 20, malId: '20', episode: 1 }), null)
})

test('no MAL id, or an empty dubbed list → null (any doubt = no warning)', async () => {
  const { findDubGap } = await fresh()
  assert.equal(await findDubGap({ anilistId: 99, malId: null, episode: 1 }), null)
  store.clear() // drop the 6 h cache the first load wrote, so the new list is fetched
  lists.titles = { dubbed: [] }
  const second = await fresh()
  assert.equal(await second.findDubGap({ anilistId: 99, malId: 99, episode: 1 }), null)
  store.clear()
  lists.titles = {} // no "dubbed" key at all
  const third = await fresh()
  assert.equal(await third.findDubGap({ anilistId: 99, malId: 99, episode: 1 }), null)
})

// ── per-episode answer (AniSchedule, airing dubs) ─────────────────────────────
test('airing dub, next dub episode already out → dubbed up to that episode', async () => {
  lists.schedule = [airing(500, 5, past())]
  const { findDubGap } = await fresh()
  assert.equal(await findDubGap({ anilistId: 500, malId: 1, episode: 5 }), null)
  assert.deepEqual(await findDubGap({ anilistId: 500, malId: 1, episode: 6 }), { kind: 'episode', lastDubbed: 5 })
})

test('airing dub, next dub episode still in the future → dubbed up to the one before', async () => {
  lists.schedule = [airing(500, 5, future())]
  const { findDubGap } = await fresh()
  assert.equal(await findDubGap({ anilistId: 500, malId: 1, episode: 4 }), null)
  assert.deepEqual(await findDubGap({ anilistId: '500', malId: 1, episode: '5' }), { kind: 'episode', lastDubbed: 4 })
})

test('airing dub whose first episode is not out yet → { kind: "title" }', async () => {
  lists.schedule = [airing(500, 1, future())]
  const { findDubGap } = await fresh()
  assert.deepEqual(await findDubGap({ anilistId: 500, malId: 20, episode: 1 }), { kind: 'title' })
})

test('the airing answer wins over the MAL-Dubs list', async () => {
  // In MAL-Dubs (malId 20) but the airing dub only reached ep 3.
  lists.schedule = [airing(500, 4, future())]
  const { findDubGap } = await fresh()
  assert.deepEqual(await findDubGap({ anilistId: 500, malId: 20, episode: 10 }), { kind: 'episode', lastDubbed: 3 })
})

test('incomplete schedule entries are ignored', async () => {
  lists.schedule = [
    { media: { media: {} }, episodeNumber: 3, episodeDate: past() }, // no id
    { media: { media: { id: 501 } }, episodeDate: past() }, // no episode
    { media: { media: { id: 502 } }, episodeNumber: 3 }, // no date
    { episodeNumber: 3, episodeDate: past() }, // no media
  ]
  const { findDubGap } = await fresh()
  // 501/502 fall through to the MAL-Dubs answer (malId 20 is dubbed → null)
  assert.equal(await findDubGap({ anilistId: 501, malId: 20, episode: 99 }), null)
  assert.equal(await findDubGap({ anilistId: 502, malId: 20, episode: 99 }), null)
  const cached = JSON.parse(store.get(CACHE_KEY))
  assert.deepEqual(cached.airing, [])
})

// ── loading, caching, failures ────────────────────────────────────────────────
test('loads both lists once, even for concurrent calls, and caches them', async () => {
  const { findDubGap } = await fresh()
  await Promise.all([
    findDubGap({ anilistId: 1, malId: 20, episode: 1 }),
    findDubGap({ anilistId: 2, malId: 99, episode: 1 }),
    findDubGap({ anilistId: 3, malId: 5114, episode: 1 }),
  ])
  assert.deepEqual(fetched.sort(), [TITLES_URL, SCHEDULE_URL].sort())
  const cached = JSON.parse(store.get(CACHE_KEY))
  assert.deepEqual(cached.dubbedMalIds, [20, 5114])
  assert.ok(Date.now() - cached.savedAt < 5000)
})

test('a fresh cache (< 6 h) is used without fetching', async () => {
  store.set(CACHE_KEY, JSON.stringify({ savedAt: Date.now() - HOUR, airing: [], dubbedMalIds: [42] }))
  const { findDubGap } = await fresh()
  assert.deepEqual(await findDubGap({ anilistId: 1, malId: 20, episode: 1 }), { kind: 'title' }, 'answer comes from the cache')
  assert.deepEqual(fetched, [])
})

test('an expired (> 6 h) or corrupt cache is refetched', async () => {
  store.set(CACHE_KEY, JSON.stringify({ savedAt: Date.now() - 7 * HOUR, airing: [], dubbedMalIds: [42] }))
  const { findDubGap } = await fresh()
  assert.equal(await findDubGap({ anilistId: 1, malId: 20, episode: 1 }), null, 'answer comes from the new lists')
  assert.equal(fetched.length, 2)

  store.set(CACHE_KEY, '{broken')
  fetched = []
  const second = await fresh()
  assert.equal(await second.findDubGap({ anilistId: 1, malId: 20, episode: 1 }), null)
  assert.equal(fetched.length, 2)
})

test('a list that fails to load → null (no warning), and a later call retries', async () => {
  failNext = 1
  const { findDubGap } = await fresh()
  assert.equal(await findDubGap({ anilistId: 1, malId: 99, episode: 1 }), null)
  assert.equal(store.has(CACHE_KEY), false, 'a failure is not cached')
  assert.deepEqual(await findDubGap({ anilistId: 1, malId: 99, episode: 1 }), { kind: 'title' }, 'retry succeeded')
})
