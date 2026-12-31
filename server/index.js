// BloodFang backend. The React frontend talks ONLY to this server, which handles
// CORS. Catalog, metadata, search and filters come straight from AniList's
// GraphQL API; our own player's episodes come from anitaku.io (/api/stream) and
// are relayed through /api/proxy.
import express from 'express'
import cors from 'cors'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DIST_DIR = path.join(__dirname, '..', 'dist')
const HAS_BUILD = fs.existsSync(path.join(DIST_DIR, 'index.html'))

const app = express()

// ─── Access rules ────────────────────────────────────────────────────────────
// Browsers may call this API only from the live site (or ALLOWED_ORIGINS), plus
// localhost while developing. Requests with no Origin (our own same-origin
// pages, curl) get no CORS header and simply work as before.
const IS_PROD = process.env.NODE_ENV === 'production'
const LIVE_ORIGINS = 'https://bloodfang-anime.web.app,https://bloodfang-anime.firebaseapp.com'
const ALLOWED_ORIGINS = new Set(
  (process.env.ALLOWED_ORIGINS || LIVE_ORIGINS)
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean),
)
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/
export const isAllowedOrigin = (origin) =>
  Boolean(origin) && (ALLOWED_ORIGINS.has(origin) || (!IS_PROD && LOCAL_ORIGIN.test(origin)))

// Behind a host's load balancer (Render etc.) the client IP is in
// X-Forwarded-For. Only trust it in production, so nobody can fake it locally.
app.set('trust proxy', process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) : IS_PROD ? 1 : false)

app.use(
  cors({
    origin: (origin, cb) => cb(null, isAllowedOrigin(origin)),
    methods: ['GET', 'HEAD'],
    exposedHeaders: ['Content-Range', 'Content-Length', 'Accept-Ranges'],
  }),
)

// Per-IP fixed-window rate limits. On by default in production; RATE_LIMIT=on
// or off overrides. No timers: windows reset lazily when a request comes in.
const RATE_LIMIT = (process.env.RATE_LIMIT || (IS_PROD ? 'on' : 'off')) === 'on'
export function rateLimiter(max, windowMs = 60_000) {
  const hits = new Map() // ip -> { start, n }
  return (req, res, next) => {
    if (!RATE_LIMIT) return next()
    const now = Date.now()
    const key = req.ip || 'unknown'
    let h = hits.get(key)
    if (!h || now - h.start >= windowMs) {
      h = { start: now, n: 0 }
      hits.set(key, h)
      if (hits.size > 5000) {
        for (const [k, v] of hits) if (now - v.start >= windowMs) hits.delete(k)
      }
    }
    h.n += 1
    if (h.n > max) {
      res.setHeader('Retry-After', String(Math.ceil((h.start + windowMs - now) / 1000)))
      return res.status(429).json({ error: 'Too many requests. Please slow down.' })
    }
    next()
  }
}
const LIMITS = { stream: 20, proxy: 900, api: 120 } // requests per minute per IP
app.use('/api/stream', rateLimiter(LIMITS.stream))
app.use('/api/proxy', rateLimiter(LIMITS.proxy))
const apiLimiter = rateLimiter(LIMITS.api)
app.use('/api', (req, res, next) =>
  /^\/(stream|proxy|health)(\/|$)/.test(req.path) ? next() : apiLimiter(req, res, next),
)

const PORT = process.env.PORT || 3001
const PER_PAGE = 24

// Small wrapper so every route reports upstream failures cleanly instead of
// hanging or crashing the process (these providers break/rate-limit often).
const route = (handler) => async (req, res) => {
  try {
    res.json(await handler(req))
  } catch (err) {
    console.error(`[${req.path}]`, err?.message || err)
    res.status(502).json({ error: err?.message || 'Upstream provider error' })
  }
}

const page = (req) => Number(req.query.page) || 1

// Tiny in-memory TTL cache for AniList responses. AniList rate-limits (and
// occasionally 5xxs), so caching identical calls for a few minutes smooths out
// the browse/detail experience. Only successful results are cached.
const _cache = new Map()
async function cached(key, ttlMs, fn) {
  const hit = _cache.get(key)
  if (hit && hit.exp > Date.now()) return hit.val
  const val = await fn()
  _cache.set(key, { val, exp: Date.now() + ttlMs })
  // Opportunistic cleanup so the map can't grow unbounded.
  if (_cache.size > 500) {
    const now = Date.now()
    for (const [k, v] of _cache) if (v.exp < now) _cache.delete(k)
  }
  return val
}
const CACHE_META = 10 * 60 * 1000 // metadata/episodes change rarely
const CACHE_SEARCH = 5 * 60 * 1000 // search/browse results

// Reliable episode list straight from AniList (always up, unlike the scraper
// mirrors). Returns episodes with titles, thumbnails and legal streaming links
// (Crunchyroll, etc.). Used so the detail page always shows episodes even when
// the in-app streaming provider is down.
function fetchAniListEpisodes(id) {
  return cached(`eps:${id}`, CACHE_META, async () => {
    const query = `query($id:Int){Media(id:$id,type:ANIME){episodes streamingEpisodes{title thumbnail url site}}}`
    const res = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables: { id: Number(id) } }),
    })
    if (!res.ok) throw new Error(`AniList responded ${res.status}`)
    const json = await res.json()
    const media = json?.data?.Media
    const list = media?.streamingEpisodes ?? []
    // Normalise to the same shape the UI already uses for episodes.
    return list.map((ep, i) => ({
      id: ep.url, // external link acts as the id here
      number: i + 1,
      title: ep.title,
      image: ep.thumbnail,
      url: ep.url,
      site: ep.site,
      external: true, // opens the legal streaming site in a new tab
    }))
  })
}

// Shared GraphQL selection + mapper for a "card" (grid poster) — reused by the
// related/recommendations lists so they match the shape the UI grid expects.
const MEDIA_CARD_FIELDS = `idMal title{romaji english userPreferred} coverImage{extraLarge large} averageScore episodes format startDate{year}`
const toCard = (m) => ({
  id: m.id,
  malId: m.idMal,
  title: m.title,
  image: m.coverImage?.extraLarge || m.coverImage?.large,
  rating: m.averageScore,
  totalEpisodes: m.episodes,
  type: m.format,
  releaseDate: m.startDate?.year,
})

// Reliable title metadata straight from AniList GraphQL (always up, fast).
// Returns the same shape the detail page already expects.
function fetchAniListMeta(id) {
  return cached(`meta:${id}`, CACHE_META, () => _fetchAniListMeta(id))
}
async function _fetchAniListMeta(id) {
  const query = `query($id:Int){Media(id:$id,type:ANIME){
    id idMal title{romaji english userPreferred native}
    coverImage{extraLarge large} bannerImage description
    genres averageScore episodes duration status format startDate{year}
    nextAiringEpisode{ episode }
    trailer{ id site thumbnail }
    characters(sort:ROLE,perPage:12){ edges{ role node{ name{ full } image{ large } } } }
    relations{ edges{ relationType node{ id type ${MEDIA_CARD_FIELDS} } } }
    recommendations(sort:RATING_DESC,perPage:12){ nodes{ mediaRecommendation{ id type ${MEDIA_CARD_FIELDS} } } }
  }
  lastAired: Page(perPage:1){ airingSchedules(mediaId:$id,notYetAired:false,sort:EPISODE_DESC){ episode } }
  }`
  const res = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables: { id: Number(id) } }),
  })
  if (!res.ok) throw new Error(`AniList responded ${res.status}`)
  const data = (await res.json())?.data
  const m = data?.Media
  if (!m) throw new Error('Title not found on AniList')
  // Related titles (sequels/prequels/etc.) — anime only, tagged with the relation.
  const related = (m.relations?.edges ?? [])
    .filter((e) => e.node?.type === 'ANIME')
    .map((e) => ({ ...toCard(e.node), relation: e.relationType }))
  // "You might also like" — anime only, de-duped, best first.
  const recommendations = (m.recommendations?.nodes ?? [])
    .map((n) => n.mediaRecommendation)
    .filter((r) => r?.type === 'ANIME')
    .map(toCard)
  return {
    id: m.id,
    malId: m.idMal,
    title: m.title,
    image: m.coverImage?.extraLarge || m.coverImage?.large,
    cover: m.bannerImage,
    description: m.description,
    genres: m.genres ?? [],
    rating: m.averageScore, // 0–100, matches Consumet's convention
    totalEpisodes: m.episodes,
    duration: m.duration,
    status: m.status,
    type: m.format,
    releaseDate: m.startDate?.year,
    // For airing shows, the next episode number → (n-1) is the latest aired,
    // used to list ALL episodes when `episodes` is null (e.g. One Piece).
    nextAiringEpisode: m.nextAiringEpisode?.episode ?? null,
    // Latest aired episode from the schedule — covers long runners/hiatus shows
    // that have no `episodes` total AND no nextAiringEpisode (e.g. Chiikawa).
    lastAiredEpisode: data?.lastAired?.airingSchedules?.[0]?.episode ?? null,
    // Only YouTube trailers can be embedded; ignore other hosts.
    trailer: m.trailer?.site === 'youtube' ? { id: m.trailer.id, thumbnail: m.trailer.thumbnail } : null,
    characters: (m.characters?.edges ?? []).map((e) => ({
      name: e.node?.name?.full,
      image: e.node?.image?.large,
      role: e.role,
    })),
    related,
    recommendations,
  }
}

// Home feeds (trending / popular), straight from AniList. The query and the
// result mapping copy what @consumet/extensions returned, so the JSON keeps the
// exact same shape: string ids, status words ('Ongoing', 'Completed', ...),
// cover = banner image, releaseDate = seasonYear. imageHash / coverHash /
// thumbnailHash are Consumet's placeholder value ('hash'), kept only so the
// response doesn't change.
const FEED_SORT = {
  trending: ['TRENDING_DESC', 'POPULARITY_DESC'],
  popular: ['POPULARITY_DESC'],
}
const FEED_STATUS = {
  RELEASING: 'Ongoing',
  FINISHED: 'Completed',
  NOT_YET_RELEASED: 'Not yet aired',
  CANCELLED: 'Cancelled',
  HIATUS: 'Hiatus',
}
const placeholderHash = (url) => (url?.length === 0 ? '' : 'hash')

function fetchAniListFeed(kind, page = 1) {
  return cached(`feed:${kind}:${page}`, CACHE_SEARCH, () => _fetchAniListFeed(kind, page))
}
async function _fetchAniListFeed(kind, page) {
  const query = `query($page:Int,$size:Int,$sort:[MediaSort]){
    Page(page:$page,perPage:$size){
      pageInfo{ currentPage hasNextPage }
      media(type:ANIME,isAdult:false,sort:$sort){
        id idMal status(version:2) title{ userPreferred romaji english native } genres
        trailer{ id site thumbnail } description format bannerImage
        coverImage{ extraLarge large medium color } episodes duration seasonYear averageScore
      }
    }
  }`
  const res = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables: { page, size: PER_PAGE, sort: FEED_SORT[kind] } }),
  })
  if (!res.ok) throw new Error(`AniList responded ${res.status}`)
  const p = (await res.json())?.data?.Page
  if (!p) throw new Error('AniList returned no page')
  return {
    currentPage: p.pageInfo.currentPage,
    hasNextPage: p.pageInfo.hasNextPage,
    results: p.media.map((m) => {
      const image = m.coverImage?.extraLarge ?? m.coverImage?.large ?? m.coverImage?.medium
      const cover = m.bannerImage ?? m.coverImage?.extraLarge ?? m.coverImage?.large ?? m.coverImage?.medium
      return {
        id: m.id.toString(),
        malId: m.idMal,
        title: { romaji: m.title.romaji, english: m.title.english, native: m.title.native, userPreferred: m.title.userPreferred },
        image,
        imageHash: placeholderHash(image),
        trailer: {
          id: m.trailer?.id,
          site: m.trailer?.site,
          thumbnail: m.trailer?.thumbnail,
          thumbnailHash: placeholderHash(m.trailer?.thumbnail),
        },
        description: m.description,
        status: FEED_STATUS[m.status] ?? 'Unknown',
        cover,
        coverHash: placeholderHash(cover),
        rating: m.averageScore,
        releaseDate: m.seasonYear,
        color: m.coverImage?.color,
        genres: m.genres,
        totalEpisodes: isNaN(m.episodes) ? 0 : m.episodes,
        duration: m.duration,
        type: m.format,
      }
    }),
  }
}

// AniList's fixed genre list. Anything a user selects that ISN'T one of these
// (e.g. "Isekai") is an AniList *tag*, so we route it to tag_in instead.
const ANILIST_GENRES = new Set([
  'Action', 'Adventure', 'Comedy', 'Drama', 'Ecchi', 'Fantasy', 'Horror',
  'Mahou Shoujo', 'Mecha', 'Music', 'Mystery', 'Psychological', 'Romance',
  'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller',
])

// Direct AniList search — supports free text, genres, TAGS (Isekai, etc.) and
// sort (rating/date/popularity). Reliable (AniList is always up) and returns the
// same result shape the grid already uses.
function fetchAniListSearch(opts) {
  return cached(`search:${JSON.stringify(opts)}`, CACHE_SEARCH, () => _fetchAniListSearch(opts))
}
async function _fetchAniListSearch({
  query,
  genres = [],
  tags = [],
  sort,
  year,
  season,
  format,
  status,
  allowAdult = false,
  page = 1,
}) {
  // AniList treats isAdult:null as a literal filter (matches nothing), so to show
  // adult titles we OMIT the argument entirely rather than passing null.
  const adultArg = allowAdult ? '' : 'isAdult:false,'
  const gql = `query($page:Int,$perPage:Int,$search:String,$genres:[String],$tags:[String],$sort:[MediaSort],$year:Int,$season:MediaSeason,$format:MediaFormat,$status:MediaStatus){
    Page(page:$page,perPage:$perPage){
      pageInfo{ hasNextPage currentPage }
      media(type:ANIME,${adultArg}search:$search,genre_in:$genres,tag_in:$tags,sort:$sort,seasonYear:$year,season:$season,format:$format,status:$status){
        id idMal title{romaji english userPreferred}
        coverImage{extraLarge large} averageScore episodes format startDate{year} genres
      }
    }
  }`
  const res = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      query: gql,
      variables: {
        page,
        perPage: PER_PAGE,
        search: query || undefined,
        genres: genres.length ? genres : undefined,
        tags: tags.length ? tags : undefined,
        sort,
        year: year || undefined,
        season: season || undefined,
        format: format || undefined,
        status: status || undefined,
      },
    }),
  })
  if (!res.ok) throw new Error(`AniList responded ${res.status}`)
  const data = (await res.json())?.data?.Page
  const results = (data?.media ?? []).map((m) => ({
    id: m.id,
    malId: m.idMal,
    title: m.title,
    image: m.coverImage?.extraLarge || m.coverImage?.large,
    rating: m.averageScore, // 0–100 (card shows /10)
    totalEpisodes: m.episodes,
    type: m.format,
    releaseDate: m.startDate?.year,
    genres: m.genres ?? [],
  }))
  return { results, currentPage: data?.pageInfo?.currentPage ?? page, hasNextPage: Boolean(data?.pageInfo?.hasNextPage) }
}

// Race a promise against a timeout so a down/slow provider can't hang a request.
const withTimeout = (promise, ms, label = 'request') =>
  Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms),
    ),
  ])

// `resolver` names the episode source /api/stream uses (anitaku.io). Bump `build`
// whenever we ship a change we need to confirm actually landed on a host.
app.get('/api/health', (_req, res) => res.json({ ok: true, resolver: 'anitaku', build: '2026-12-08' }))

// Home feed
app.get('/api/trending', route((req) => fetchAniListFeed('trending', page(req))))
app.get('/api/popular', route((req) => fetchAniListFeed('popular', page(req))))

// Friendly sort keys → AniList MediaSort enums (used by advancedSearch).
const SORT_MAP = {
  trending: ['TRENDING_DESC'],
  popular: ['POPULARITY_DESC'],
  score: ['SCORE_DESC'], // top rated
  newest: ['START_DATE_DESC'],
  oldest: ['START_DATE'],
  title: ['TITLE_ROMAJI'],
}

// Search + category filter (genres AND tags like Isekai) + sort, in one endpoint.
// /api/search?q=naruto&genres=Action,Isekai&sort=score
app.get(
  '/api/search',
  route((req) => {
    const q = (req.query.q || '').toString().trim()
    const chips = (req.query.genres || '')
      .toString()
      .split(',')
      .map((g) => g.trim())
      .filter(Boolean)
    const sortKey = (req.query.sort || '').toString()
    // Advanced filters (all optional). Year/season/format/status map straight to
    // AniList media args; empty strings are treated as "any".
    const year = Number(req.query.year) || undefined
    const season = (req.query.season || '').toString().toUpperCase() || undefined
    const format = (req.query.format || '').toString().toUpperCase() || undefined
    const status = (req.query.status || '').toString().toUpperCase() || undefined
    const allowAdult = req.query.adult === '1'
    const hasAdvanced = Boolean(year || season || format || status)

    // Nothing selected → home feed (trending).
    if (!q && !chips.length && !sortKey && !hasAdvanced)
      return fetchAniListFeed('trending', page(req))

    // Split selected chips into real AniList genres vs tags (e.g. Isekai).
    const genres = chips.filter((c) => ANILIST_GENRES.has(c))
    const tags = chips.filter((c) => !ANILIST_GENRES.has(c))
    // Chosen sort, else relevance for a text query, else most-popular.
    const sort = SORT_MAP[sortKey] || (q ? ['SEARCH_MATCH'] : ['POPULARITY_DESC'])

    return fetchAniListSearch({
      query: q || null,
      genres,
      tags,
      sort,
      year,
      season,
      format,
      status,
      allowAdult,
      page: page(req),
    })
  }),
)

// Full details for one title (AniList id) — FAST PATH.
// Only the two quick, reliable AniList calls (metadata + episode list) run here,
// in parallel, so the detail page paints in ~1–2s even when the scraper sources
// are down. The slower dub check moves to /api/dub, which the page fetches after
// it has painted (see below). `dubAvailable: null` here → dub-first by default.
app.get(
  '/api/info/:id',
  route(async (req) => {
    const id = req.params.id
    const [metaRes, streamRes] = await Promise.allSettled([
      withTimeout(fetchAniListMeta(id), 8000, 'AniList metadata'),
      withTimeout(fetchAniListEpisodes(id), 6000, 'AniList episodes'),
    ])
    if (metaRes.status !== 'fulfilled') throw metaRes.reason // no metadata → 502 → retry UI
    const streamingEpisodes = streamRes.status === 'fulfilled' ? streamRes.value : []
    return { ...metaRes.value, streamingEpisodes, dubAvailable: null }
  }),
)

// Dub availability. The detail page fetches this after it paints. The HiAnime
// check behind it is gone (the site has been unreachable since 2026-11), so the
// answer is always null = unknown, and the page stays dub-first. Dub detection
// for the player now lives in the browser (src/dubInfo.js).
app.get(
  '/api/dub/:id',
  route(async () => ({ dubAvailable: null })),
)

// ─── M1 · Custom-player stream resolver ──────────────────────────────────────
// Turns (AniList id, episode number, sub/dub) into a real .m3u8 URL + subtitle
// tracks so OUR OWN hls.js player (M3) can play it with a 2-min pre-load buffer,
// a real subtitle-language menu, and no pop-up ads. The source is anitaku.io.
//
//   GET /api/stream?anilist=<id>&ep=<n>&type=sub|dub
//   →   { ok:true, m3u8|url, kind?, subtitles:[{lang,url}], burnedSubs?,
//         intro:{start,end}|null, outro:{start,end}|null, headers, provider, type }
//   or  { ok:false, error }   ← frontend falls back to the embed player
//
// Stream links expire quickly, so results are cached only briefly. Failures are
// NOT cached, so a retry can still succeed after a transient provider hiccup.
const CACHE_STREAM = 5 * 60 * 1000

// Demo stream for building/testing our player while the real source is
// blocked: Apple's public HLS example (multiple qualities + subtitle tracks).
const STREAM_DEMO = process.env.STREAM_DEMO === '1'
const DEMO_STREAM = {
  ok: true,
  m3u8: 'https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_fmp4/master.m3u8',
  subtitles: [],
  headers: {},
  // Made-up skip windows (the clip is 600 s) so the player's Skip intro /
  // Skip outro buttons can be tested. Real sources send null when unknown.
  intro: { start: 5, end: 35 },
  outro: { start: 570, end: 600 },
  provider: 'demo (Apple HLS example)',
}

// Lightweight AniList title lookup (romaji, english, synonyms) so we can search
// anitaku.io, which is title-based (no AniList-id mapping).
function fetchTitles(id) {
  return cached(`titles:${id}`, CACHE_META, async () => {
    const query = `query($id:Int){Media(id:$id,type:ANIME){title{romaji english}synonyms format}}`
    const res = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables: { id: Number(id) } }),
    })
    if (!res.ok) throw new Error(`AniList responded ${res.status}`)
    return (await res.json())?.data?.Media ?? null
  })
}

// Loose title key for matching AniList titles against search results.
const norm = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

// ─── anitaku.io resolver ─────────────────────────────────────────────────────
// A WordPress site whose episodes are single 720p MP4s (subtitles burned in)
// hosted on Blogger. Blogger's video links only work for the User-Agent that
// requested them, so every request here uses RELAY_UA, the same one /api/proxy
// streams with. Titles must match exactly: a miss falls back to Vidnest, which
// is far better than quietly playing the wrong show.
const RELAY_UA = 'Mozilla/5.0 BloodFang-relay'
const ANITAKU = 'https://anitaku.io'
const CACHE_ANITAKU_SERIES = 30 * 60 * 1000

async function anitakuFetch(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': RELAY_UA },
    redirect: 'follow',
    signal: AbortSignal.timeout(12000),
  })
  if (!res.ok) throw new Error(`anitaku.io responded ${res.status}`)
  return { html: await res.text(), finalUrl: res.url }
}

const decodeEntities = (s) =>
  (s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')

// Compares titles across sites: "Journey's"/"Journey’s" and "2nd Season"/"Season 2".
const titleKey = (s) =>
  norm(decodeEntities(s).replace(/['’`]/g, ''))
    .replace(/\b(\d+)(?:st|nd|rd|th) season\b/g, 'season $1')

const anitakuSlug = (url) => url.replace(/\/$/, '').split('/').pop()

function anitakuEpisodeLinks(html) {
  const found = html.match(/https:\/\/anitaku\.io\/[a-z0-9-]+-english-(?:subbed|dubbed)\/?/g) ?? []
  return [...new Set(found)].map((url) => ({
    url,
    number: Number(url.match(/-episode-(\d+)-english-/)?.[1]) || null,
    dub: /-english-dubbed/.test(url),
  }))
}

// AniList id → the matching series on anitaku.io and its episode links.
function findAnitakuSeries(anilistId) {
  return cached(`anitaku:series:${anilistId}`, CACHE_ANITAKU_SERIES, async () => {
    const meta = await withTimeout(fetchTitles(anilistId), 8000, 'AniList title')
    const names = [meta?.title?.english, meta?.title?.romaji, ...(meta?.synonyms ?? [])].filter(Boolean)
    if (!names.length) throw new Error('No title for that AniList id')
    const wanted = new Set(names.map(titleKey))

    for (const term of names.slice(0, 2)) {
      const { html: json } = await anitakuFetch(
        `${ANITAKU}/wp-json/wp/v2/search?per_page=20&search=${encodeURIComponent(term)}`,
      )
      const series = JSON.parse(json).filter((r) => r.subtype === 'series')
      const exact = series.find((r) => wanted.has(titleKey(r.title)))
      // No exact name: the series page also lists alternative titles.
      for (const candidate of exact ? [exact] : series.slice(0, 3)) {
        const { html, finalUrl } = await anitakuFetch(candidate.url)
        if (finalUrl.includes('/browse')) continue
        const alt = decodeEntities(html.match(/<span class="alter">([^<]*)/)?.[1]).split(',')
        if (candidate === exact || alt.some((a) => wanted.has(titleKey(a)))) {
          return { slug: anitakuSlug(candidate.url), format: meta?.format, links: anitakuEpisodeLinks(html) }
        }
      }
    }
    throw new Error('Title not found on anitaku.io')
  })
}

// Every player on an episode page: the visible iframe + base64 server options.
function anitakuPlayerUrls(html) {
  const decoded = [...html.matchAll(/<option[^>]*value="([A-Za-z0-9+/=]{20,})"/g)].map((m) =>
    Buffer.from(m[1], 'base64').toString('utf8'),
  )
  const urls = [html, ...decoded].flatMap((h) =>
    [...h.matchAll(/<iframe[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&')),
  )
  return [...new Set(urls)]
}

async function bloggerMp4(playerUrl) {
  const { html } = await anitakuFetch(playerUrl)
  const text = html
    .replace(/&quot;/g, '"')
    .replace(/\\u003d/g, '=')
    .replace(/\\u0026/g, '&')
    .replace(/&amp;/g, '&')
    .replace(/\\\//g, '/')
  const urls = text.match(/https:\/\/[^"\\\s]*googlevideo\.com\/videoplayback[^"\\\s]*/g) ?? []
  const byItag = (n) => urls.find((u) => new RegExp(`[?&]itag=${n}(&|$)`).test(u))
  if (byItag(22)) return { url: byItag(22), quality: '720p' }
  if (byItag(18)) return { url: byItag(18), quality: '360p' }
  return null
}

async function resolveViaAnitaku({ anilistId, episode, type }) {
  const dub = type === 'dub'
  const series = await findAnitakuSeries(anilistId)
  const sameAudio = series.links.filter((l) => l.dub === dub)
  let link = sameAudio.find((l) => l.number === Number(episode))
  // Movies have one page and often no episode number in the address.
  if (!link && series.format === 'MOVIE' && Number(episode) === 1) link = sameAudio[0]
  // Series pages can list only part of a long run, so also try the usual address.
  const pageUrl =
    link?.url ??
    `${ANITAKU}/${series.slug}-episode-${episode}-english-${dub ? 'dubbed' : 'subbed'}/`

  const { html, finalUrl } = await anitakuFetch(pageUrl)
  if (finalUrl.includes('/browse')) throw new Error(`Episode ${episode} not on anitaku.io`)

  for (const playerUrl of anitakuPlayerUrls(html)) {
    if (!/blogger\.com\/video\.g/.test(playerUrl)) continue
    const video = await bloggerMp4(playerUrl)
    if (video) {
      return {
        ok: true,
        url: video.url,
        kind: 'mp4',
        subtitles: [],
        burnedSubs: true, // subtitles are drawn into the picture: no on/off switch
        intro: null, // anitaku gives no intro/outro times
        outro: null,
        headers: {},
        provider: `anitaku.io · ${video.quality} · subtitles in the video`,
        type: dub ? 'dub' : 'sub',
      }
    }
  }
  throw new Error('No playable video on that episode page')
}

// anitaku.io is the only episode source. HiAnime (the aniwatch / Consumet
// scrapers) was removed on 2026-12-08: unreachable since 2026-11.
const resolveStream = (opts) => resolveViaAnitaku(opts)

app.get(
  '/api/stream',
  route(async (req) => {
    const anilistId = Number(req.query.anilist)
    const episode = Number(req.query.ep)
    const type = req.query.type === 'dub' ? 'dub' : 'sub'
    if (!anilistId || !episode) return { ok: false, error: 'anilist and ep are required' }
    // Demo mode (STREAM_DEMO=1): serve a public test stream so the player can be
    // built/tested while the real source is blocked. Same response shape.
    if (STREAM_DEMO) return { ...DEMO_STREAM, type }
    const key = `stream:${anilistId}:${episode}:${type}`
    try {
      return await cached(key, CACHE_STREAM, () => resolveStream({ anilistId, episode, type }))
    } catch (err) {
      // Graceful fallback: never 502 here — the frontend reads ok:false and drops
      // back to the embed player, so the app never dead-ends on a broken source.
      return { ok: false, error: err?.message || 'Could not resolve stream' }
    }
  }),
)

// ─── M2 · HLS relay (CORS proxy) ─────────────────────────────────────────────
// Stream CDNs usually refuse cross-origin playback and often require a Referer.
// Our player loads everything through here instead:
//   GET /api/proxy?url=<absolute http(s) url>&ref=<referer to send, optional>
// Playlists (.m3u8) are rewritten so every segment / key / sub-playlist / init
// map ALSO goes through this route; media is streamed straight through (Range
// requests supported, nothing buffered in memory).
const PRIVATE_HOST =
  /^(localhost|0\.0\.0\.0|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|\[?f[cd])/i

// The relay only fetches from the hosts our sources actually use: Blogger's
// video CDN (where anitaku's MP4s live), plus Apple's public test stream in
// STREAM_DEMO mode. Everything else is refused, so this is not an open proxy.
const PROXY_HOSTS = ['googlevideo.com', ...(STREAM_DEMO ? ['devstreaming-cdn.apple.com'] : [])]
// A Referer is only forwarded when it points at a source we use.
const REF_HOSTS = ['anitaku.io', 'blogger.com', ...PROXY_HOSTS]
const hostIn = (list, host) => list.some((d) => host === d || host.endsWith(`.${d}`))
export const proxyHostAllowed = (host) => hostIn(PROXY_HOSTS, String(host).toLowerCase())
const MAX_REDIRECTS = 5
// Relays running at once: per client IP and in total (a free instance has
// little memory and bandwidth).
const RELAY_PER_IP = 6
const RELAY_TOTAL = 30
const relaysByIp = new Map()
let relaysTotal = 0

class RelayError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

// fetch() that follows redirects itself, so every hop is checked against
// PROXY_HOSTS (a redirect can't lead the relay somewhere else).
async function fetchAllowed(url, init) {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const u = new URL(current)
    if (u.protocol !== 'https:' || PRIVATE_HOST.test(u.hostname) || !proxyHostAllowed(u.hostname)) {
      throw new RelayError(403, 'url not allowed')
    }
    const r = await fetch(u.href, { ...init, redirect: 'manual' })
    const loc = r.status >= 300 && r.status < 400 ? r.headers.get('location') : null
    if (!loc) return { upstream: r, finalUrl: u.href }
    await r.body?.cancel().catch(() => {})
    current = new URL(loc, u).href
  }
  throw new RelayError(502, 'too many redirects')
}

function proxify(target, ref) {
  return `/api/proxy?url=${encodeURIComponent(target)}${ref ? `&ref=${encodeURIComponent(ref)}` : ''}`
}

// Rewrite every URI in an HLS playlist to go through the relay.
function rewritePlaylist(text, baseUrl, ref) {
  const abs = (u) => proxify(new URL(u, baseUrl).href, ref)
  return text
    .split(/\r?\n/)
    .map((line) => {
      const t = line.trim()
      if (!t) return line
      if (t.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (_, u) => `URI="${abs(u)}"`)
      return abs(t)
    })
    .join('\n')
}

app.get('/api/proxy', async (req, res) => {
  let target
  try {
    target = new URL(String(req.query.url || ''))
  } catch {
    return res.status(400).json({ error: 'bad url' })
  }
  if (target.protocol !== 'https:' || PRIVATE_HOST.test(target.hostname) || !proxyHostAllowed(target.hostname)) {
    return res.status(403).json({ error: 'url not allowed' })
  }
  let ref = ''
  try {
    const r = req.query.ref ? new URL(String(req.query.ref)) : null
    if (r && r.protocol === 'https:' && hostIn(REF_HOSTS, r.hostname.toLowerCase())) ref = r.href
  } catch {
    /* bad referer: send none */
  }
  const headers = { 'User-Agent': RELAY_UA }
  if (ref) {
    headers.Referer = ref
    headers.Origin = new URL(ref).origin
  }
  if (req.headers.range) headers.Range = req.headers.range

  const ip = req.ip || 'unknown'
  if (relaysTotal >= RELAY_TOTAL || (relaysByIp.get(ip) || 0) >= RELAY_PER_IP) {
    res.setHeader('Retry-After', '5')
    return res.status(429).json({ error: 'Too many videos loading at once. Try again shortly.' })
  }
  relaysTotal += 1
  relaysByIp.set(ip, (relaysByIp.get(ip) || 0) + 1)
  let released = false
  const release = () => {
    if (released) return
    released = true
    relaysTotal -= 1
    const n = (relaysByIp.get(ip) || 1) - 1
    if (n > 0) relaysByIp.set(ip, n)
    else relaysByIp.delete(ip)
  }

  // Seeking in an MP4 drops the connection; stop the upstream download with it.
  const upstreamAbort = new AbortController()
  res.on('close', () => {
    upstreamAbort.abort()
    release()
  })

  try {
    const { upstream, finalUrl } = await fetchAllowed(target.href, {
      headers,
      signal: upstreamAbort.signal,
    })
    const type = upstream.headers.get('content-type') || ''
    const isPlaylist = /mpegurl|m3u/i.test(type) || /\.m3u8(\?|$)/i.test(finalUrl)

    if (isPlaylist) {
      const text = await upstream.text()
      if (!upstream.ok || !text.trimStart().startsWith('#EXTM3U')) {
        return res.status(upstream.ok ? 502 : upstream.status).send(text.slice(0, 200))
      }
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl')
      res.setHeader('Cache-Control', 'no-store')
      return res.send(rewritePlaylist(text, finalUrl, ref))
    }

    // Media / keys / subtitles: stream through untouched.
    res.status(upstream.status)
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      const v = upstream.headers.get(h)
      if (v) res.setHeader(h, v)
    }
    if (!upstream.body) return res.end()
    const { Readable } = await import('node:stream')
    Readable.fromWeb(upstream.body).on('error', () => res.end()).pipe(res)
  } catch (err) {
    release()
    if (!res.headersSent) {
      res.status(err instanceof RelayError ? err.status : 502).json({ error: err?.message || 'relay failed' })
    }
  }
})

// In production, this one server also serves the built React app (dist/), so the
// whole thing runs on a single port with no Vite. In dev there's no build, so we
// skip this and the Vite dev server handles the UI on :5173.
if (HAS_BUILD) {
  app.use(express.static(DIST_DIR))
  // SPA fallback: any non-API route serves index.html (Express 5-safe — no path
  // pattern, just a trailing middleware).
  app.use((req, res, next) => {
    if (req.path.startsWith('/api')) return next()
    res.sendFile(path.join(DIST_DIR, 'index.html'))
  })
}

// Exported so tests can mount the routes without opening a port.
export default app

// Listen only when run as the entry point (`node server/index.js`, Docker, npm
// scripts) or under pm2, whose wrapper is argv[1] (deploy/ecosystem.config.cjs).
// Lower-cased because Windows may report the drive letter in either case.
const isEntry =
  process.env.pm_id !== undefined ||
  (!!process.argv[1] &&
    path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase())

if (isEntry) {
  app.listen(PORT, () => {
    if (HAS_BUILD) {
      console.log(`BloodFang running at http://localhost:${PORT}  (app + API on one port)`)
    } else {
      console.log(`BloodFang API listening on http://localhost:${PORT}  (no build — run "npm run build" for production)`)
    }
  })
}
