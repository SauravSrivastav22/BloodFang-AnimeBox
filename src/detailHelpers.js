// Pure helpers for the detail page (no React, no DOM), so tests can import
// them directly with node --test.

// Episodes per range chunk, so a 1000+ episode title doesn't render every button.
export const EP_PAGE = 100

// Best-known episode count, shared by the episode list, Prev/Next and the ←/→
// keys. Explicit total, else the latest aired episode (nextAiringEpisode - 1,
// or the airing schedule's last aired episode for shows on a break), else
// however many rich episodes we have.
export function episodeTotal(info) {
  const rich = info?.streamingEpisodes?.length ?? 0
  const airedCount = info?.nextAiringEpisode
    ? info.nextAiringEpisode - 1
    : info?.lastAiredEpisode || 0
  const knownCount = info?.totalEpisodes || info?.currentEpisode || airedCount || 0
  // Single-unit formats (movie/music/special) with a known count: trust it —
  // AniList sometimes pads streamingEpisodes with a PV, which would otherwise add
  // a bogus extra episode. Everything else takes max() so long TV shows all eps.
  const singleUnit = ['MOVIE', 'MUSIC', 'SPECIAL'].includes(info?.type)
  return singleUnit && knownCount ? knownCount : Math.max(knownCount, rich)
}

// Highest episode that has actually aired. A currently-airing show lists its
// full planned count (e.g. 13) but only eps < nextAiringEpisode exist yet —
// the embed players show "couldn't find this episode" for the rest.
export function airedLimit(info) {
  return info?.nextAiringEpisode ? info.nextAiringEpisode - 1 : Infinity
}

export function stripHtml(html = '') {
  return html.replace(/<[^>]*>/g, '')
}

// SEQUEL → "Sequel", SIDE_STORY → "Side Story", etc.
export function prettyRelation(rel = '') {
  return rel.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}
