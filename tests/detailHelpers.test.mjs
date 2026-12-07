// Unit tests for the pure detail-page helpers (src/detailHelpers.js).
// Run: npm test   (node --test, no extra packages)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EP_PAGE, episodeTotal, airedLimit, stripHtml, prettyRelation } from '../src/detailHelpers.js'

const eps = (n) => Array.from({ length: n }, (_, i) => ({ number: i + 1 }))

test('EP_PAGE is 100 episodes per range chip', () => {
  assert.equal(EP_PAGE, 100)
})

test('episodeTotal: movie trusts its known count, ignores a padded streaming list (issue #9)', () => {
  assert.equal(episodeTotal({ type: 'MOVIE', totalEpisodes: 1, streamingEpisodes: eps(2) }), 1)
  assert.equal(episodeTotal({ type: 'SPECIAL', totalEpisodes: 3, streamingEpisodes: eps(5) }), 3)
  assert.equal(episodeTotal({ type: 'MUSIC', totalEpisodes: 1, streamingEpisodes: eps(4) }), 1)
})

test('episodeTotal: movie with no known count falls back to the streaming list', () => {
  assert.equal(episodeTotal({ type: 'MOVIE', totalEpisodes: null, streamingEpisodes: eps(2) }), 2)
})

test('episodeTotal: long runner with no total uses nextAiringEpisode - 1 (One Piece, issue #6)', () => {
  assert.equal(
    episodeTotal({ type: 'TV', totalEpisodes: null, nextAiringEpisode: 1181, streamingEpisodes: eps(69) }),
    1180,
  )
})

test('episodeTotal: show on a break uses the last aired episode (Chiikawa edge, 2026-11-08)', () => {
  assert.equal(episodeTotal({ type: 'TV', totalEpisodes: null, nextAiringEpisode: null, lastAiredEpisode: 382 }), 382)
})

test('episodeTotal: nextAiringEpisode wins over lastAiredEpisode', () => {
  assert.equal(episodeTotal({ nextAiringEpisode: 11, lastAiredEpisode: 9 }), 10)
})

test('episodeTotal: explicit total, else currentEpisode, else aired count', () => {
  assert.equal(episodeTotal({ type: 'TV', totalEpisodes: 12, nextAiringEpisode: 11 }), 12)
  assert.equal(episodeTotal({ type: 'TV', currentEpisode: 7, nextAiringEpisode: 20 }), 7)
})

test('episodeTotal: TV takes the larger of the known count and the streaming list', () => {
  assert.equal(episodeTotal({ type: 'TV', totalEpisodes: 12, streamingEpisodes: eps(13) }), 13)
  assert.equal(episodeTotal({ type: 'TV', totalEpisodes: 24, streamingEpisodes: eps(13) }), 24)
})

test('episodeTotal: nothing known gives 0, and null/undefined info does not throw', () => {
  assert.equal(episodeTotal({}), 0)
  assert.equal(episodeTotal(null), 0)
  assert.equal(episodeTotal(undefined), 0)
})

test('airedLimit: airing show stops at the latest aired episode (unaired cutoff)', () => {
  assert.equal(airedLimit({ totalEpisodes: 12, nextAiringEpisode: 11 }), 10)
})

test('airedLimit: finished or unknown show has no cutoff', () => {
  assert.equal(airedLimit({ totalEpisodes: 12, nextAiringEpisode: null }), Infinity)
  assert.equal(airedLimit(null), Infinity)
})

test('stripHtml removes tags and keeps the text', () => {
  assert.equal(stripHtml('A <i>pirate</i> story.<br><br>Source: <a href="x">Wiki</a>'), 'A pirate story.Source: Wiki')
  assert.equal(stripHtml(), '')
})

test('prettyRelation turns AniList enums into labels', () => {
  assert.equal(prettyRelation('SEQUEL'), 'Sequel')
  assert.equal(prettyRelation('SIDE_STORY'), 'Side Story')
  assert.equal(prettyRelation('ALTERNATIVE'), 'Alternative')
  assert.equal(prettyRelation(), '')
})
