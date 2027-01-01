// Unit tests for the slow-link ceiling in src/player/playerCore.js (tooSlow)
// and the ABR up-switch cap in BloodPlayer's hls config.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const core = await import('../src/player/playerCore.js')
const { tooSlow, SLOW_WINDOW_S, SLOW_MIN_PLAYED_S, NET_RETRIES_PLAYING } = core

// log entries every `step` seconds of trying, playing at `rate` s of video per s
const steady = (seconds, rate, step = 1) => {
  const log = []
  for (let w = 0; w <= seconds; w += step) log.push({ w, p: w * rate })
  return log
}

test('slow-link constants: 30 s played in a 120 s window; 6 retries while playing', () => {
  assert.equal(SLOW_WINDOW_S, 120)
  assert.equal(SLOW_MIN_PLAYED_S, 30)
  assert.equal(NET_RETRIES_PLAYING, 6)
  assert.ok(SLOW_MIN_PLAYED_S < SLOW_WINDOW_S)
})

test('tooSlow: empty or short logs are never too slow (needs a whole window)', () => {
  assert.equal(tooSlow([]), false)
  assert.equal(tooSlow([{ w: 0, p: 0 }]), false)
  assert.equal(tooSlow(steady(119, 0)), false, 'no progress but under one window')
})

test('tooSlow: a stuck link is too slow once a whole window passes', () => {
  assert.equal(tooSlow(steady(120, 0)), true)
  assert.equal(tooSlow(steady(300, 0)), true)
})

test('tooSlow: real-time playback is fine', () => {
  assert.equal(tooSlow(steady(120, 1)), false)
  assert.equal(tooSlow(steady(600, 1)), false)
})

test('tooSlow: the 30 s line — 0.2x too slow, 0.25x exactly 30 s is fine, 0.3x fine', () => {
  assert.equal(tooSlow(steady(120, 0.2)), true)
  assert.equal(tooSlow(steady(120, 0.25)), false, 'exactly 30 s played is not less than 30')
  assert.equal(tooSlow(steady(120, 0.3)), false)
})

test('tooSlow: judges only the LAST window, not the whole history', () => {
  // 200 s fine, then 120 s stuck -> too slow
  const log = steady(200, 1)
  for (let w = 201; w <= 320; w++) log.push({ w, p: 200 })
  assert.equal(tooSlow(log), true)
  // 200 s stuck, then 120 s real time -> fine again
  const log2 = steady(200, 0)
  for (let w = 201; w <= 320; w++) log2.push({ w, p: w - 200 })
  assert.equal(tooSlow(log2), false)
})

test('tooSlow: sparse logs and custom window/minPlayed', () => {
  assert.equal(tooSlow(steady(120, 0.1, 10)), true)
  assert.equal(tooSlow(steady(60, 0, 5), 60, 10), true)
  assert.equal(tooSlow(steady(60, 0.5, 5), 60, 10), false)
  assert.equal(tooSlow(steady(59, 0, 1), 60, 10), false)
})

test('tooSlow does not mutate its input', () => {
  const log = steady(150, 0.1)
  const copy = JSON.stringify(log)
  tooSlow(log)
  assert.equal(JSON.stringify(log), copy)
})

test('BloodPlayer hls config caps ABR up-switching (0.5 up / 0.8 stay)', () => {
  const src = readFileSync(fileURLToPath(new URL('../src/player/BloodPlayer.jsx', import.meta.url)), 'utf8')
  assert.match(src, /abrBandWidthUpFactor:\s*0\.5\b/)
  assert.match(src, /abrBandWidthFactor:\s*0\.8\b/)
})
