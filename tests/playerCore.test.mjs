// Unit tests for src/player/playerCore.js (BloodPlayer's pure helpers).
// Built-ins only; no DOM, no network. Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../src/player/playerCore.js', import.meta.url))
const core = await import('../src/player/playerCore.js')

test('playerCore is pure: no imports, no DOM/network/storage globals in its source', () => {
  const code = readFileSync(SRC, 'utf8')
    .replace(/\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
  assert.doesNotMatch(code, /^\s*import\s/m)
  assert.doesNotMatch(code, /\bimport\s*\(/)
  for (const g of ['window', 'document', 'fetch', 'localStorage', 'navigator', 'XMLHttpRequest', 'setTimeout']) {
    assert.doesNotMatch(code, new RegExp(`\\b${g}\\b`), `uses ${g}`)
  }
})

test('constants', () => {
  assert.deepEqual(core.SPEEDS, [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2])
  assert.deepEqual(core.SUB_SIZES, ['s', 'm', 'l', 'xl'])
  assert.equal(core.SEEK_STEP, 10)
  assert.equal(core.ARROW_STEP, 5)
  assert.equal(core.NEXT_COUNTDOWN, 8)
  assert.equal(core.DOUBLE_TAP_MS, 300)
})

test('formatTime: m:ss, h:mm:ss, floors, bad input -> 0:00', () => {
  assert.equal(core.formatTime(0), '0:00')
  assert.equal(core.formatTime(59.9), '0:59')
  assert.equal(core.formatTime(75), '1:15')
  assert.equal(core.formatTime(600), '10:00')
  assert.equal(core.formatTime(3599), '59:59')
  assert.equal(core.formatTime(3600), '1:00:00')
  assert.equal(core.formatTime(3725), '1:02:05')
  for (const bad of [-5, NaN, Infinity, undefined, null, '12']) assert.equal(core.formatTime(bad), '0:00')
})

test('clamp', () => {
  assert.equal(core.clamp(5, 0, 10), 5)
  assert.equal(core.clamp(-1, 0, 10), 0)
  assert.equal(core.clamp(11, 0, 10), 10)
})

test('seekTarget: clamps to [0, duration]; unknown duration has no cap', () => {
  assert.equal(core.seekTarget(38.5, 5, 600), 43.5)
  assert.equal(core.seekTarget(3, -10, 600), 0)
  assert.equal(core.seekTarget(595, 10, 600), 600)
  assert.equal(core.seekTarget(100, 10, NaN), 110)
  assert.equal(core.seekTarget(100, 10, 0), 110)
  assert.equal(core.seekTarget(100, 10, Infinity), 110)
  assert.equal(core.seekTarget(undefined, 10, 600), 10)
})

test('fractionAt: 0..1, zero/bad width -> 0', () => {
  assert.equal(core.fractionAt(150, 100, 200), 0.25)
  assert.equal(core.fractionAt(50, 100, 200), 0)
  assert.equal(core.fractionAt(400, 100, 200), 1)
  assert.equal(core.fractionAt(150, 100, 0), 0)
  assert.equal(core.fractionAt(150, 100, NaN), 0)
})

test('resumeTime: skip the first 5 s and the last 10 s', () => {
  assert.equal(core.resumeTime(123, 600), 123)
  assert.equal(core.resumeTime(5, 600), 0)
  assert.equal(core.resumeTime(5.1, 600), 5.1)
  assert.equal(core.resumeTime(589.9, 600), 589.9)
  assert.equal(core.resumeTime(590, 600), 0)
  assert.equal(core.resumeTime(123, NaN), 123)
  assert.equal(core.resumeTime('123', 600), 123)
  assert.equal(core.resumeTime(null, 600), 0)
  assert.equal(core.resumeTime('junk', 600), 0)
})

test('bufferedAhead: only the range under the playhead counts', () => {
  assert.equal(core.bufferedAhead([], 10), 0)
  assert.equal(core.bufferedAhead([[0, 30]], 10), 20)
  assert.equal(core.bufferedAhead([[0, 30], [60, 90]], 10), 20)
  assert.equal(core.bufferedAhead([[10.4, 40]], 10), 30)
  assert.equal(core.bufferedAhead([[60, 90]], 10), 0)
  assert.equal(core.bufferedAhead([[0, 5]], 10), 0)
})

test('normWindow: valid {start,end} or null', () => {
  assert.deepEqual(core.normWindow({ start: 5, end: 35 }), { start: 5, end: 35 })
  assert.deepEqual(core.normWindow({ start: '5', end: '35' }), { start: 5, end: 35 })
  for (const bad of [null, undefined, 5, 'x', {}, { start: 35, end: 5 }, { start: 5, end: 5 }, { start: -1, end: 5 }, { start: 0, end: NaN }]) {
    assert.equal(core.normWindow(bad), null, JSON.stringify(bad))
  }
})

test('activeSkip: intro/outro windows, hidden in the last second, null-safe', () => {
  const intro = { start: 5, end: 35 }
  const outro = { start: 570, end: 600 }
  assert.equal(core.activeSkip(4.9, intro, outro), null)
  assert.equal(core.activeSkip(5, intro, outro), 'intro')
  assert.equal(core.activeSkip(6, intro, outro), 'intro')
  assert.equal(core.activeSkip(33.9, intro, outro), 'intro')
  assert.equal(core.activeSkip(34, intro, outro), null)
  assert.equal(core.activeSkip(300, intro, outro), null)
  assert.equal(core.activeSkip(575, intro, outro), 'outro')
  assert.equal(core.activeSkip(599, intro, outro), null)
  // The live anitaku reply sends intro:null, outro:null.
  assert.equal(core.activeSkip(10, null, null), null)
  assert.equal(core.activeSkip(575, null, outro), 'outro')
})

test('tapZone: thirds; zero width -> middle', () => {
  assert.equal(core.tapZone(10, 390), 'back')
  assert.equal(core.tapZone(195, 390), 'middle')
  assert.equal(core.tapZone(380, 390), 'forward')
  assert.equal(core.tapZone(130, 390), 'middle')
  assert.equal(core.tapZone(261, 390), 'forward')
  assert.equal(core.tapZone(10, 0), 'middle')
})

test('keyAction: the shortcut map', () => {
  const k = (key, extra = {}) => core.keyAction({ key, ...extra })
  assert.deepEqual(k(' '), { type: 'toggle' })
  assert.deepEqual(k('k'), { type: 'toggle' })
  assert.deepEqual(k('K'), { type: 'toggle' })
  assert.deepEqual(k('ArrowLeft'), { type: 'seek', delta: -5 })
  assert.deepEqual(k('ArrowRight'), { type: 'seek', delta: 5 })
  assert.deepEqual(k('j'), { type: 'seek', delta: -10 })
  assert.deepEqual(k('L'), { type: 'seek', delta: 10 })
  assert.deepEqual(k('ArrowUp'), { type: 'volume', delta: 0.05 })
  assert.deepEqual(k('ArrowDown'), { type: 'volume', delta: -0.05 })
  assert.deepEqual(k('m'), { type: 'mute' })
  assert.deepEqual(k('f'), { type: 'fullscreen' })
  assert.deepEqual(k('p'), { type: 'pip' })
  assert.deepEqual(k('c'), { type: 'subs' })
  assert.deepEqual(k('s'), { type: 'skip' })
  assert.deepEqual(k('N', { shiftKey: true }), { type: 'next' })
  assert.equal(k('n'), null)
  assert.equal(k('N'), null) // Caps Lock without Shift is not Shift+N
  assert.deepEqual(k('>'), { type: 'speed', dir: 1 })
  assert.deepEqual(k('.', { shiftKey: true }), { type: 'speed', dir: 1 })
  assert.deepEqual(k('<'), { type: 'speed', dir: -1 })
  assert.deepEqual(k(',', { shiftKey: true }), { type: 'speed', dir: -1 })
  assert.equal(k('.'), null)
  assert.deepEqual(k('Home'), { type: 'seekTo', fraction: 0 })
  assert.deepEqual(k('End'), { type: 'seekTo', fraction: 1 })
  assert.deepEqual(k('0'), { type: 'seekTo', fraction: 0 })
  assert.deepEqual(k('5'), { type: 'seekTo', fraction: 0.5 })
  assert.deepEqual(k('9'), { type: 'seekTo', fraction: 0.9 })
  assert.equal(k('Enter'), null)
  assert.equal(k('Escape'), null)
  assert.equal(k('10'), null)
})

test('keyAction: Ctrl/Meta/Alt combos and bad input go to the browser', () => {
  for (const mod of ['ctrlKey', 'metaKey', 'altKey']) {
    assert.equal(core.keyAction({ key: 'f', [mod]: true }), null, mod)
    assert.equal(core.keyAction({ key: 'ArrowLeft', [mod]: true }), null, mod)
  }
  assert.equal(core.keyAction(null), null)
  assert.equal(core.keyAction(undefined), null)
})

test('SHORTCUTS: every listed key is handled by keyAction', () => {
  assert.equal(core.SHORTCUTS.length, 12)
  for (const [, label] of core.SHORTCUTS) assert.equal(typeof label, 'string')
  const probes = { 'Space / K': ' ', 'M': 'm', 'F': 'f', 'P': 'p', 'C': 'c', 'S': 's' }
  for (const [keys] of core.SHORTCUTS) {
    if (probes[keys]) assert.ok(core.keyAction({ key: probes[keys] }), keys)
  }
})

test('stepSpeed: steps within SPEEDS, unknown speed starts from 1x', () => {
  assert.equal(core.stepSpeed(1, 1), 1.25)
  assert.equal(core.stepSpeed(1, -1), 0.75)
  assert.equal(core.stepSpeed(2, 1), 2)
  assert.equal(core.stepSpeed(0.5, -1), 0.5)
  assert.equal(core.stepSpeed(1.1, 1), 1.25)
  assert.equal(core.stepSpeed(undefined, -1), 0.75)
})

test('qualityLabel / qualityOptions: best first, one per label, kbps fallback', () => {
  assert.equal(core.qualityLabel({ height: 720 }), '720p')
  assert.equal(core.qualityLabel({ bitrate: 800000 }), '800 kbps')
  assert.equal(core.qualityLabel({}), '0 kbps')
  const levels = [
    { i: 0, height: 360, bitrate: 800000 },
    { i: 1, height: 1080, bitrate: 5000000 },
    { i: 2, height: 720, bitrate: 2500000 },
    { i: 3, height: 720, bitrate: 3000000 },
  ]
  assert.deepEqual(core.qualityOptions(levels), [
    { value: 1, label: '1080p' },
    { value: 3, label: '720p' },
    { value: 0, label: '360p' },
  ])
  assert.deepEqual(levels.map((l) => l.i), [0, 1, 2, 3], 'input not mutated')
  assert.deepEqual(core.qualityOptions([]), [])
  assert.deepEqual(core.qualityOptions([{ i: 0, bitrate: 500000 }, { i: 1, bitrate: 1500000 }]), [
    { value: 1, label: '1500 kbps' },
    { value: 0, label: '500 kbps' },
  ])
})

test('defaultSubKey: English if present, else off', () => {
  assert.equal(core.defaultSubKey([{ key: 'a', label: 'Spanish' }, { key: 'b', label: 'English' }]), 'b')
  assert.equal(core.defaultSubKey([{ key: 'x', label: 'en' }]), 'x')
  assert.equal(core.defaultSubKey([{ key: 'x', label: 'en-US' }]), 'x')
  assert.equal(core.defaultSubKey([{ key: 'x', label: 'english (CC)' }]), 'x')
  assert.equal(core.defaultSubKey([{ key: 'x', label: 'Enhanced' }]), 'off')
  assert.equal(core.defaultSubKey([{ key: 'x', label: 'Bengali' }]), 'off')
  assert.equal(core.defaultSubKey([{ key: 'x' }]), 'off')
  assert.equal(core.defaultSubKey([]), 'off')
})

test('keyBelongsToControl: fields, slider arrows, Space/Enter on buttons and menu items', () => {
  for (const tag of ['INPUT', 'TEXTAREA', 'SELECT']) assert.equal(core.keyBelongsToControl(tag, null, 'k'), true)
  assert.equal(core.keyBelongsToControl('DIV', 'slider', 'ArrowLeft'), true)
  assert.equal(core.keyBelongsToControl('DIV', 'slider', 'Home'), true)
  assert.equal(core.keyBelongsToControl('DIV', 'slider', 'k'), false)
  assert.equal(core.keyBelongsToControl('BUTTON', null, ' '), true)
  assert.equal(core.keyBelongsToControl('BUTTON', null, 'Enter'), true)
  assert.equal(core.keyBelongsToControl('BUTTON', null, 'ArrowRight'), false)
  assert.equal(core.keyBelongsToControl('DIV', 'menuitemradio', ' '), true)
  assert.equal(core.keyBelongsToControl('DIV', 'menuitem', 'Enter'), true)
  assert.equal(core.keyBelongsToControl('DIV', null, ' '), false)
  assert.equal(core.keyBelongsToControl('VIDEO', null, 'ArrowRight'), false)
})

test('stall-recovery constants', () => {
  assert.equal(core.STALL_NUDGE_MS, 8000)
  assert.equal(core.STALL_RECONNECT_MS, 20000)
  assert.ok(core.STALL_NUDGE_MS < core.STALL_RECONNECT_MS)
  assert.equal(core.MAX_AUTO_RETRIES, 1)
})

test('gapJumpTarget: jump a small hole to the next range start (+0.05), else null', () => {
  assert.equal(core.gapJumpTarget([], 10), null)
  assert.equal(core.gapJumpTarget([[0, 10]], 5), null) // inside loaded data
  assert.equal(core.gapJumpTarget([[0, 10], [11, 20]], 9.8), 11.05) // stuck at the end of a range
  assert.equal(core.gapJumpTarget([[0, 10], [11, 20]], 10), 11.05)
  assert.equal(core.gapJumpTarget([[0, 10], [13, 20]], 9.8), null) // hole too big for the default 2 s
  assert.equal(core.gapJumpTarget([[0, 10], [13, 20]], 9.8, 5), 13.05)
  assert.equal(core.gapJumpTarget([[12, 20], [11, 15]], 10), 11.05) // nearest start wins, any order
  assert.equal(core.gapJumpTarget([[5, 9]], 10), null) // ranges behind the playhead don't count
  assert.equal(core.gapJumpTarget([[0, 10.3], [11, 20]], 10), 11.05) // < 0.5 s left counts as stuck
  assert.equal(core.gapJumpTarget([[0, 10.6], [11, 20]], 10), null) // > 0.5 s left: not stuck yet
})
