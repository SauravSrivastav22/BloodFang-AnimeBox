// Unit tests for the browser-storage stores: history.js, favorites.js,
// blood.js, settings.js. A tiny in-memory localStorage and an EventTarget
// "window" stand in for the browser; both are removed again at the end.
import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'

const store = new Map()
const fakeStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
}
const fakeWindow = new EventTarget()
// Save the original property descriptors (never read the values: Node's own
// built-in localStorage getter prints an ExperimentalWarning when touched).
const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
Object.defineProperty(globalThis, 'localStorage', { value: fakeStorage, configurable: true, writable: true })
Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true })

after(() => {
  if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage)
  else delete globalThis.localStorage
  if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow)
  else delete globalThis.window
})

const history = await import('../src/history.js')
const favorites = await import('../src/favorites.js')
const blood = await import('../src/blood.js')
const settings = await import('../src/settings.js')

// Count events of one type fired during fn().
function countEvents(type, fn) {
  let n = 0
  const on = () => n++
  fakeWindow.addEventListener(type, on)
  try {
    fn()
  } finally {
    fakeWindow.removeEventListener(type, on)
  }
  return n
}

beforeEach(() => store.clear())

// ── history.js (Continue Watching + watched marks) ────────────────────────────
test('history: saveProgress puts the newest title first, one entry per title', () => {
  history.saveProgress({ id: 1, title: 'A', episode: 1 })
  history.saveProgress({ id: 2, title: 'B', episode: 3 })
  history.saveProgress({ id: '1', title: 'A', episode: 2 }) // same id as a string
  const list = history.getHistory()
  assert.deepEqual(list.map((e) => [String(e.id), e.episode]), [['1', 2], ['2', 3]])
  assert.equal(typeof list[0].updatedAt, 'number')
})

test('history: keeps at most 20 titles', () => {
  for (let i = 1; i <= 25; i++) history.saveProgress({ id: i, episode: 1 })
  const list = history.getHistory()
  assert.equal(list.length, 20)
  assert.equal(list[0].id, 25)
})

test('history: ignores entries without an id', () => {
  history.saveProgress({ title: 'no id' })
  assert.deepEqual(history.getHistory(), [])
})

test('history: remove and clear', () => {
  history.saveProgress({ id: 1 })
  history.saveProgress({ id: 2 })
  assert.deepEqual(history.removeFromHistory(1).map((e) => e.id), [2])
  assert.deepEqual(history.clearHistory(), [])
  assert.deepEqual(history.getHistory(), [])
})

test('history: corrupt or non-array storage reads as empty', () => {
  store.set('devilapp:continue-watching', '{not json')
  assert.deepEqual(history.getHistory(), [])
  store.set('devilapp:continue-watching', '{"a":1}')
  assert.deepEqual(history.getHistory(), [])
})

test('history: user writes fire bloodfang:datachange, sync writes (replaceHistory) do not', () => {
  assert.equal(countEvents('bloodfang:datachange', () => history.saveProgress({ id: 1 })), 1)
  assert.equal(countEvents('bloodfang:datachange', () => history.replaceHistory([{ id: 9 }])), 0)
  assert.deepEqual(history.getHistory().map((e) => e.id), [9])
  assert.deepEqual(history.replaceHistory('junk'), [])
})

test('history: watched episodes are a sorted, de-duplicated set per title', () => {
  history.markEpisodeWatched(21, 3)
  history.markEpisodeWatched('21', 1)
  history.markEpisodeWatched(21, '3')
  assert.deepEqual([...history.getWatchedEpisodes(21)], [1, 3])
  assert.deepEqual(history.getWatchedMap(), { 21: [1, 3] })
  assert.equal(history.getWatchedEpisodes(999).size, 0)
})

test('history: replaceWatched is silent (no sync push loop)', () => {
  assert.equal(countEvents('bloodfang:datachange', () => history.replaceWatched({ 5: [1, 2] })), 0)
  assert.deepEqual([...history.getWatchedEpisodes(5)], [1, 2])
})

// ── favorites.js (My List) ────────────────────────────────────────────────────
test('favorites: add, isFavorite (string/number ids), remove', () => {
  favorites.addFavorite({ id: 21, title: 'One Piece' })
  assert.equal(favorites.isFavorite('21'), true)
  assert.equal(favorites.isFavorite(22), false)
  favorites.removeFavorite(21)
  assert.deepEqual(favorites.getFavorites(), [])
})

test('favorites: re-adding moves the title to the front without duplicating it', () => {
  favorites.addFavorite({ id: 1 })
  favorites.addFavorite({ id: 2 })
  favorites.addFavorite({ id: 1 })
  assert.deepEqual(favorites.getFavorites().map((e) => e.id), [1, 2])
})

test('favorites: toggle flips the state and reports it', () => {
  assert.equal(favorites.toggleFavorite({ id: 7 }).favorited, true)
  assert.equal(favorites.toggleFavorite({ id: 7 }).favorited, false)
  assert.deepEqual(favorites.toggleFavorite({}), { list: [], favorited: false })
})

test('favorites: keeps at most 200 titles; replaceFavorites is silent', () => {
  for (let i = 1; i <= 205; i++) favorites.addFavorite({ id: i })
  assert.equal(favorites.getFavorites().length, 200)
  assert.equal(countEvents('bloodfang:datachange', () => favorites.replaceFavorites([{ id: 1 }])), 0)
  assert.equal(favorites.getFavorites().length, 1)
})

// ── blood.js (vial meter) ─────────────────────────────────────────────────────
test('blood: fills one drop at a time, clamps at MAX_BLOOD and fires "full" there', () => {
  assert.equal(blood.MAX_BLOOD, 6)
  let fulls = 0
  const onFull = () => fulls++
  fakeWindow.addEventListener('bloodfang:full', onFull)
  try {
    for (let i = 1; i <= 5; i++) assert.equal(blood.addBlood(), i)
    assert.equal(fulls, 0)
    assert.equal(blood.addBlood(), 6)
    assert.equal(blood.addBlood(), 6) // stays at max
    assert.equal(fulls, 2)
  } finally {
    fakeWindow.removeEventListener('bloodfang:full', onFull)
  }
})

test('blood: reset empties the vial; bad stored values read as 0..MAX', () => {
  blood.addBlood()
  blood.resetBlood()
  assert.equal(blood.getBlood(), 0)
  store.set('bloodfang:blood', 'abc')
  assert.equal(blood.getBlood(), 0)
  store.set('bloodfang:blood', '99')
  assert.equal(blood.getBlood(), 6)
  store.set('bloodfang:blood', '-3')
  assert.equal(blood.getBlood(), 0)
})

// ── settings.js ───────────────────────────────────────────────────────────────
const SETTINGS_DEFAULTS = {
  audio: 'dub',
  loader: true,
  animations: true,
  adult: false,
  player: 'bloodfang',
  autoNext: true,
  subSize: 'm',
}

test('settings: defaults (dub audio, loader + animations on, adult off, BloodFang player)', () => {
  assert.deepEqual(settings.getSettings(), SETTINGS_DEFAULTS)
})

test('settings: old saved settings (no player keys) gain the new defaults; a saved choice is kept', () => {
  store.set('bloodfang:settings', JSON.stringify({ audio: 'sub', loader: false, animations: true, adult: false }))
  assert.deepEqual(settings.getSettings(), { ...SETTINGS_DEFAULTS, audio: 'sub', loader: false })
  store.set('bloodfang:settings', JSON.stringify({ player: 'classic', autoNext: false, subSize: 'xl' }))
  const s = settings.getSettings()
  assert.equal(s.player, 'classic')
  assert.equal(s.autoNext, false)
  assert.equal(s.subSize, 'xl')
  assert.equal(s.audio, 'dub')
  store.delete('bloodfang:settings')
})

test('settings: setSettings merges, persists, and fires the settings + datachange events', () => {
  let detail = null
  const on = (e) => (detail = e.detail)
  fakeWindow.addEventListener(settings.SETTINGS_EVENT, on)
  try {
    const changes = countEvents('bloodfang:datachange', () => settings.setSettings({ audio: 'sub' }))
    assert.equal(changes, 1)
  } finally {
    fakeWindow.removeEventListener(settings.SETTINGS_EVENT, on)
  }
  assert.equal(detail.audio, 'sub')
  assert.equal(settings.getSettings().audio, 'sub')
  assert.equal(settings.getSettings().loader, true)
})

test('settings: applySettings (cloud pull) fills defaults and does not fire datachange', () => {
  assert.equal(countEvents('bloodfang:datachange', () => settings.applySettings({ adult: true })), 0)
  assert.deepEqual(settings.getSettings(), { ...SETTINGS_DEFAULTS, adult: true })
})

test('settings: corrupt storage falls back to defaults', () => {
  store.set('bloodfang:settings', '{oops')
  assert.equal(settings.getSettings().audio, 'dub')
})
