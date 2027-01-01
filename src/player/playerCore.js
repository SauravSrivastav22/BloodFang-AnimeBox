// BloodPlayer's pure helpers: no DOM, no network, no side effects at import.
// Everything here is plain input -> output so it can be unit-tested offline.

export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
export const SUB_SIZES = ['s', 'm', 'l', 'xl']
export const SEEK_STEP = 10 // seconds for J/L, double-tap and the ±10 buttons
export const ARROW_STEP = 5 // seconds for ← / →
export const VOLUME_STEP = 0.05
export const NEXT_COUNTDOWN = 8 // seconds before autoplay-next starts the next episode
// Stall recovery: after STALL_NUDGE_MS of buffering we jump small gaps and ask
// for data again; after STALL_RECONNECT_MS we reconnect (resolve again, resume
// where we were) up to MAX_AUTO_RETRIES times, then move to the next source.
export const STALL_NUDGE_MS = 8000
// Slow-link ceiling: less than SLOW_MIN_PLAYED_S of video played during the
// last SLOW_WINDOW_S seconds of trying to play = this link can't carry it.
export const SLOW_WINDOW_S = 120
export const SLOW_MIN_PLAYED_S = 30
// Network errors after the first frame: retries before the normal fail path.
export const NET_RETRIES_PLAYING = 6

// True when the last `windowS` seconds of trying to play produced less than
// `minPlayed` seconds of video. `log` = [{ w, p }, ...] oldest first, where
// w = seconds spent trying to play (not paused) and p = seconds played, both
// running totals. False until the log covers a whole window.
export function tooSlow(log, windowS = SLOW_WINDOW_S, minPlayed = SLOW_MIN_PLAYED_S) {
  const last = log[log.length - 1]
  if (!last) return false
  for (let i = log.length - 1; i >= 0; i--) {
    if (log[i].w <= last.w - windowS) return last.p - log[i].p < minPlayed
  }
  return false
}
export const STALL_RECONNECT_MS = 20000
export const MAX_AUTO_RETRIES = 1

// 75 -> "1:15", 3725 -> "1:02:05". Bad input -> "0:00".
export function formatTime(sec) {
  const s = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`
}

export function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n))
}

// Where a seek lands: never before 0, never past the end (unknown end = no cap).
export function seekTarget(current, delta, duration) {
  const end = Number.isFinite(duration) && duration > 0 ? duration : Infinity
  return clamp((Number(current) || 0) + delta, 0, end)
}

// Fraction of the bar under the pointer (0..1).
export function fractionAt(clientX, left, width) {
  if (!(width > 0)) return 0
  return clamp((clientX - left) / width, 0, 1)
}

// Resume only when it's worth it: past the first 5 s and not in the last 10 s.
export function resumeTime(saved, duration) {
  const t = Number(saved) || 0
  if (t <= 5) return 0
  if (Number.isFinite(duration) && duration > 0 && t >= duration - 10) return 0
  return t
}

// Seconds already downloaded ahead of the playhead. `ranges` is a list of
// [start, end] pairs (from video.buffered).
export function bufferedAhead(ranges, t) {
  let end = t
  for (const [s, e] of ranges) {
    if (s <= t + 0.5 && e > end) end = e
  }
  return Math.max(0, end - t)
}

// Where to jump when playback is stuck just before a small hole in the
// buffer: the start of the next loaded range if it begins within maxGap
// seconds, else null. `ranges` = [[start, end], ...].
export function gapJumpTarget(ranges, t, maxGap = 2) {
  for (const [s, e] of ranges) {
    if (s <= t + 0.05 && e > t + 0.5) return null // already inside loaded data
  }
  let best = null
  for (const [s] of ranges) {
    if (s > t && s - t <= maxGap && (best === null || s < best)) best = s
  }
  return best === null ? null : best + 0.05
}

// A source's skip window: { start, end } in seconds, or null. Bad shapes -> null.
export function normWindow(w) {
  if (!w || typeof w !== 'object') return null
  const start = Number(w.start)
  const end = Number(w.end)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || start < 0) return null
  return { start, end }
}

// Which skip button to show at time t: 'intro', 'outro' or null.
export function activeSkip(t, intro, outro) {
  const i = normWindow(intro)
  if (i && t >= i.start && t < i.end - 1) return 'intro'
  const o = normWindow(outro)
  if (o && t >= o.start && t < o.end - 1) return 'outro'
  return null
}

// Double-tap zones on touch: left third seeks back, right third seeks forward,
// the middle toggles play.
export function tapZone(x, width) {
  if (!(width > 0)) return 'middle'
  const f = x / width
  if (f < 1 / 3) return 'back'
  if (f > 2 / 3) return 'forward'
  return 'middle'
}

// Keyboard map. Takes { key, shiftKey, ctrlKey, metaKey, altKey } and returns an
// action { type, ...args } or null. Ctrl/Meta/Alt combos are left to the browser.
export function keyAction(e) {
  if (!e || e.ctrlKey || e.metaKey || e.altKey) return null
  const k = e.key
  if (k === ' ' || k === 'k' || k === 'K') return { type: 'toggle' }
  if (k === 'ArrowLeft') return { type: 'seek', delta: -ARROW_STEP }
  if (k === 'ArrowRight') return { type: 'seek', delta: ARROW_STEP }
  if (k === 'j' || k === 'J') return { type: 'seek', delta: -SEEK_STEP }
  if (k === 'l' || k === 'L') return { type: 'seek', delta: SEEK_STEP }
  if (k === 'ArrowUp') return { type: 'volume', delta: VOLUME_STEP }
  if (k === 'ArrowDown') return { type: 'volume', delta: -VOLUME_STEP }
  if (k === 'm' || k === 'M') return { type: 'mute' }
  if (k === 'f' || k === 'F') return { type: 'fullscreen' }
  if (k === 'p' || k === 'P') return { type: 'pip' }
  if (k === 'c' || k === 'C') return { type: 'subs' }
  if (k === 'N' && e.shiftKey) return { type: 'next' }
  if (k === 's' || k === 'S') return { type: 'skip' }
  if (k === '>' || (k === '.' && e.shiftKey)) return { type: 'speed', dir: 1 }
  if (k === '<' || (k === ',' && e.shiftKey)) return { type: 'speed', dir: -1 }
  if (k === 'Home') return { type: 'seekTo', fraction: 0 }
  if (k === 'End') return { type: 'seekTo', fraction: 1 }
  if (/^[0-9]$/.test(k)) return { type: 'seekTo', fraction: Number(k) / 10 }
  return null
}

// The shortcut list shown in the player's settings menu.
export const SHORTCUTS = [
  ['Space / K', 'Play / pause'],
  ['← / →', 'Back / forward 5 s'],
  ['J / L', 'Back / forward 10 s'],
  ['↑ / ↓', 'Volume'],
  ['M', 'Mute'],
  ['F', 'Fullscreen'],
  ['P', 'Picture-in-picture'],
  ['C', 'Subtitles on / off'],
  ['S', 'Skip intro / outro'],
  ['Shift+N', 'Next episode'],
  ['< / >', 'Slower / faster'],
  ['0–9', 'Jump to 0–90 %'],
]

// Next speed step up (dir 1) or down (dir -1), staying inside SPEEDS.
export function stepSpeed(current, dir) {
  let i = SPEEDS.indexOf(current)
  if (i < 0) i = SPEEDS.indexOf(1)
  return SPEEDS[clamp(i + dir, 0, SPEEDS.length - 1)]
}

// hls.js levels -> menu entries, best first, one per label.
// levels: [{ i, height, bitrate }]
export function qualityLabel(l) {
  return l.height ? `${l.height}p` : `${Math.round((l.bitrate || 0) / 1000)} kbps`
}
export function qualityOptions(levels) {
  return levels
    .slice()
    .sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bitrate || 0) - (a.bitrate || 0))
    .filter((l, i, arr) => i === 0 || qualityLabel(l) !== qualityLabel(arr[i - 1]))
    .map((l) => ({ value: l.i, label: qualityLabel(l) }))
}

// Which subtitle option to start on: English if present, else off.
export function defaultSubKey(options) {
  const en = options.find((o) => /^en\b|english/i.test(o.label || ''))
  return en ? en.key : 'off'
}

// The player only plays on a real touch device's double tap, and ignores taps on
// controls. Two taps within this many ms count as a double tap.
export const DOUBLE_TAP_MS = 300

// Is this keyboard event coming from a control that needs the key itself?
// (typing in a field, a slider's arrows, Space/Enter on a button or menu item)
export function keyBelongsToControl(tag, role, key) {
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (role === 'slider' && /^Arrow|^Home$|^End$/.test(key)) return true
  if ((tag === 'BUTTON' || role === 'menuitemradio' || role === 'menuitem') && (key === ' ' || key === 'Enter'))
    return true
  return false
}
