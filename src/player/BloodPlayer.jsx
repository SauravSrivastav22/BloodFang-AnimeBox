import { useCallback, useEffect, useRef, useState } from 'react'
import { getStream, proxied } from '../api'
import { playMp4Buffered } from '../mp4Buffer'
import { getSettings, setSettings, SETTINGS_EVENT } from '../settings'
import {
  SPEEDS,
  SUB_SIZES,
  SEEK_STEP,
  NEXT_COUNTDOWN,
  STALL_NUDGE_MS,
  STALL_RECONNECT_MS,
  MAX_AUTO_RETRIES,
  NET_RETRIES_PLAYING,
  SLOW_WINDOW_S,
  SLOW_MIN_PLAYED_S,
  tooSlow,
  DOUBLE_TAP_MS,
  SHORTCUTS,
  formatTime,
  clamp,
  seekTarget,
  fractionAt,
  resumeTime,
  bufferedAhead,
  normWindow,
  activeSkip,
  tapZone,
  gapJumpTarget,
  keyAction,
  keyBelongsToControl,
  stepSpeed,
  qualityOptions,
  defaultSubKey,
} from './playerCore'
import {
  IconPlay,
  IconPause,
  IconVolume,
  IconMute,
  IconFullscreen,
  IconExitFullscreen,
  IconPip,
  IconSettings,
  IconSubtitles,
  IconSkip,
  IconNext,
  IconBack10,
  IconFwd10,
} from './icons'
import './player.css'

// BloodPlayer: BloodFang's own video player (custom controls on a bare <video>).
// Same sources as the old NativePlayer (/api/stream -> /api/proxy, hls.js or
// our 2-minute MP4 buffer); only the controls, shortcuts, resume, skip and
// autoplay-next are new. It never dead-ends: an error offers Retry or another
// source and, if the user does nothing, falls back to the embed by itself.

// Buffer generously: aim for 2 min ahead, let it grow to 5 min when the
// connection allows, but never hold more than ~120 MB (phones). Start on a
// modest quality (500 kbps guess) and let ABR climb; don't fetch more pixels
// than the player can show.
const HLS_CONFIG = {
  maxBufferLength: 120,
  maxMaxBufferLength: 300,
  maxBufferSize: 120 * 1000 * 1000,
  backBufferLength: 60,
  capLevelToPlayerSize: true,
  // Step up only on 0.5x the measured bandwidth, stay on 0.8x: a Fast 3G run
  // climbed to 360p (~0.9 Mbps) on a 1.44 Mbps link and stalled.
  abrBandWidthUpFactor: 0.5,
  abrBandWidthFactor: 0.8,
  enableWorker: true,
}
const MP4_START_TIMEOUT_MS = 20000
const IDLE_MS = 2800 // controls hide after this long without movement while playing
const AUTO_FALLBACK_S = 10 // error -> embed fallback after this many seconds
const OFFLINE_WAIT_MS = 60000 // browser offline: wait this long for 'online' before the fallback
const MAX_OFFLINE_WAITS = 3 // per episode, so a flapping network can't loop forever

// Same key as NativePlayer, so resume positions carry over between the two.
const posKey = (id, ep) => `bloodfang:pos:${id}:${ep}`
function loadPos(id, ep) {
  try {
    return Number(localStorage.getItem(posKey(id, ep))) || 0
  } catch {
    return 0
  }
}
function savePos(id, ep, t) {
  try {
    localStorage.setItem(posKey(id, ep), String(Math.floor(t)))
  } catch {
    /* storage unavailable: resume just won't work */
  }
}
const VOL_KEY = 'bloodfang:player:volume'
function loadVolume() {
  try {
    const v = JSON.parse(localStorage.getItem(VOL_KEY) || 'null')
    return { volume: clamp(Number(v?.volume ?? 1), 0, 1), muted: Boolean(v?.muted) }
  } catch {
    return { volume: 1, muted: false }
  }
}
function saveVolume(volume, muted) {
  try {
    localStorage.setItem(VOL_KEY, JSON.stringify({ volume, muted }))
  } catch {
    /* ignore */
  }
}

const langLabel = (s) => s?.name || s?.lang || s?.label || 'Unknown'
const rangesOf = (tr) => {
  const out = []
  for (let i = 0; i < tr.length; i++) out.push([tr.start(i), tr.end(i)])
  return out
}

// One row of the settings menu. `sub` = opens a sub-page (no checked state).
function MenuItem({ checked, onClick, children, sub }) {
  return (
    <button
      type="button"
      className="bp-menu-item"
      role={sub ? 'menuitem' : 'menuitemradio'}
      aria-checked={sub ? undefined : Boolean(checked)}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

export default function BloodPlayer({
  anilistId,
  episode,
  type,
  title = '',
  onFail, // (reason) -> parent switches to an embed source
  onEnded, // () -> parent plays the next episode
  hasNext = false,
  sources = [], // [{ key, label }] for the source menu
  currentSource = '',
  onSource, // (key) -> parent switches source
}) {
  const rootRef = useRef(null)
  const videoRef = useRef(null)
  const seekRef = useRef(null)
  const hlsRef = useRef(null)
  const stopMp4Ref = useRef(null)
  const idleTimer = useRef(null)
  const lastTap = useRef({ t: 0, zone: '' })
  const toastTimer = useRef(null)
  const scrubbing = useRef(false)
  const autoRetries = useRef(0) // silent reconnects used for this episode
  const everPlayed = useRef(false) // this episode has really started playing
  const offlineWaits = useRef(0) // offline waits used for this episode
  const offlineNow = useRef(false) // an offline wait is running
  const lastGrow = useRef(0) // when the buffer last grew (new data arrived)
  const fragBusy = useRef(false) // hls.js is downloading a segment right now
  const lowered = useRef(false) // quality already dropped for this connection
  const bufTotal = useRef(0) // seconds buffered in all ranges, last tick
  const slowLog = useRef([]) // [{ w, p, t }] for tooSlow(), one entry a second
  const slowStep = useRef(0) // 0 nothing done, 1 quality lowered, 2 fallback offered
  const lastPointer = useRef('mouse')

  const [status, setStatus] = useState('resolving') // resolving | loading | ready | error
  const [error, setError] = useState('')
  const [retryNonce, setRetryNonce] = useState(0)
  const [fallbackIn, setFallbackIn] = useState(0)
  const [offlineWait, setOfflineWait] = useState(false)
  const [provider, setProvider] = useState('')
  const [burnedSubs, setBurnedSubs] = useState(false)
  const [intro, setIntro] = useState(null)
  const [outro, setOutro] = useState(null)
  const [extSubs, setExtSubs] = useState([])
  const [levels, setLevels] = useState([])
  const [level, setLevel] = useState(-1)
  const [subOptions, setSubOptions] = useState([])
  const [subKey, setSubKey] = useState('off')
  const [lastSubKey, setLastSubKey] = useState('')

  const [playing, setPlaying] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [ahead, setAhead] = useState(0)
  const [bufEnd, setBufEnd] = useState(0)
  const [{ volume, muted }, setVol] = useState(loadVolume)
  const [rate, setRate] = useState(1)
  const [idle, setIdle] = useState(false)
  const [menu, setMenu] = useState(null) // null | 'main' | 'quality' | 'speed' | 'subs' | 'size' | 'source' | 'keys'
  const [tip, setTip] = useState(null) // { x: 0..1, t }
  const [toast, setToast] = useState('')
  const [tap, setTap] = useState(null) // { zone, n } double-tap ripple
  const [fullscreen, setFullscreen] = useState(false)
  const [pip, setPip] = useState(false)
  const [nextIn, setNextIn] = useState(0) // autoplay-next countdown (0 = none)
  const [ended, setEnded] = useState(false)
  const [prefs, setPrefs] = useState(getSettings)

  const subSize = SUB_SIZES.includes(prefs.subSize) ? prefs.subSize : 'm'
  const autoNext = prefs.autoNext !== false

  useEffect(() => {
    const on = (e) => setPrefs(e.detail || getSettings())
    window.addEventListener(SETTINGS_EVENT, on)
    return () => window.removeEventListener(SETTINGS_EVENT, on)
  }, [])

  const flash = useCallback((msg) => {
    setToast(msg)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), 1600)
  }, [])
  useEffect(() => () => clearTimeout(toastTimer.current), [])

  // A new episode / audio gets a fresh allowance of silent reconnects.
  useEffect(() => {
    autoRetries.current = 0
    everPlayed.current = false
    offlineWaits.current = 0
    offlineNow.current = false
    setOfflineWait(false)
    slowStep.current = 0
  }, [anilistId, episode, type])

  // The browser says it is offline: instead of failing, wait for 'online' and
  // reconnect to our own player. Only when navigator.onLine is false; a dead
  // source on a working network fails exactly as before. Returns true when
  // the caller should stop and let the wait take over.
  const waitForOnline = () => {
    if (navigator.onLine !== false) return false
    if (offlineNow.current) return true
    if (offlineWaits.current >= MAX_OFFLINE_WAITS) return false
    offlineWaits.current += 1
    offlineNow.current = true
    setOfflineWait(true)
    return true
  }
  useEffect(() => {
    if (!offlineWait) return
    setStatus('loading')
    clearTimeout(toastTimer.current)
    setToast('Offline – will reconnect when back online')
    const end = () => {
      offlineNow.current = false
      setOfflineWait(false)
      setToast('')
    }
    const back = () => {
      end()
      setRetryNonce((n) => n + 1)
    }
    const timer = setTimeout(() => {
      end()
      if (onFail) {
        onFail('No internet connection')
      } else {
        setStatus('error')
        setError('No internet connection')
      }
    }, OFFLINE_WAIT_MS)
    window.addEventListener('online', back)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('online', back)
    }
    // Keyed on the episode too, so a change of episode drops the wait at once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offlineWait, anilistId, episode, type])

  // ── Resolve + attach the stream ─────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false
    let startTimer = null
    let retryTimer = null
    let netTimer = null
    const video = videoRef.current
    slowLog.current = []
    lastGrow.current = Date.now()
    fragBusy.current = false
    lowered.current = false
    setWaiting(false)
    setStatus('resolving')
    setError('')
    setFallbackIn(0)
    setLevels([])
    setLevel(-1)
    setSubOptions([])
    setSubKey('off')
    setExtSubs([])
    setIntro(null)
    setOutro(null)
    setBurnedSubs(false)
    setNextIn(0)
    setEnded(false)
    setTime(0)
    setDuration(0)

    const fail = (reason) => {
      if (cancelled) return
      if (waitForOnline()) {
        cancelled = true
        return
      }
      // A failure after playback had started: reconnect quietly once before
      // showing an error. Before the first frame (dead link, never starts) we
      // don't, so a dead source still falls back as fast as before.
      if (everPlayed.current && autoRetries.current < MAX_AUTO_RETRIES) {
        autoRetries.current += 1
        cancelled = true
        flash('Connection hiccup, reconnecting…')
        retryTimer = setTimeout(() => setRetryNonce((n) => n + 1), 1000)
        return
      }
      setStatus('error')
      setError(reason)
      setFallbackIn(onFail ? AUTO_FALLBACK_S : 0)
    }

    ;(async () => {
      const s = await getStream(anilistId, episode, type)
      if (cancelled) return
      if (!s?.ok || !(s.m3u8 || s.url)) return fail(s?.error || 'No stream found for this episode')
      setProvider(s.provider || '')
      setBurnedSubs(Boolean(s.burnedSubs))
      setIntro(normWindow(s.intro))
      setOutro(normWindow(s.outro))
      const ref = s.headers?.Referer || s.headers?.referer || ''
      const src = proxied(s.m3u8 || s.url, ref)
      setExtSubs((s.subtitles ?? []).map((t) => ({ lang: t.lang, url: proxied(t.url, ref) })))
      setStatus('loading')

      const saved = loadPos(anilistId, episode)
      const onReady = () => {
        if (cancelled) return
        const at = resumeTime(saved, video.duration)
        if (at) {
          video.currentTime = at
          setTime(at) // show it now, not when the first frame arrives
          flash(`Resumed at ${formatTime(at)}`)
        }
        setStatus('ready')
        video.play().catch(() => {}) // autoplay may be blocked: the big play button shows
      }

      if (s.kind === 'mp4') {
        video.addEventListener('loadedmetadata', onReady, { once: true })
        video.addEventListener('error', () => fail('This video could not be played'), { once: true })
        stopMp4Ref.current = playMp4Buffered(video, src, fail)
        startTimer = setTimeout(() => {
          if (video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) fail('This source is too slow right now')
        }, MP4_START_TIMEOUT_MS)
        return
      }

      const { default: Hls } = await import('hls.js')
      if (cancelled) return
      if (Hls.isSupported()) {
        const hls = new Hls(HLS_CONFIG)
        hlsRef.current = hls
        let netRetry = 0
        let mediaRetry = 0
        let manifestOk = false
        hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
          manifestOk = true
          setLevels(data.levels.map((l, i) => ({ i, height: l.height, bitrate: l.bitrate })))
          onReady()
        })
        hls.on(Hls.Events.FRAG_LOADING, (_e, d) => {
          if (d.frag?.type === 'main') fragBusy.current = true
        })
        for (const ev of [Hls.Events.FRAG_LOADED, Hls.Events.FRAG_LOAD_EMERGENCY_ABORTED]) {
          hls.on(ev, (_e, d) => {
            if (d.frag?.type === 'main') fragBusy.current = false
          })
        }
        hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, (_e, data) => {
          const opts = data.subtitleTracks.map((t, i) => ({ key: `hls:${i}`, label: langLabel(t) }))
          setSubOptions((prev) => [...prev.filter((o) => !o.key.startsWith('hls:')), ...opts])
        })
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (data.frag?.type === 'main') fragBusy.current = false
          if (!data.fatal) return
          // The playlist itself never loaded (hls.js has already retried it):
          // startLoad() would not fetch it again and we'd spin forever.
          if (!manifestOk) return fail(`Playback error (${data.details})`)
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            // 403/404/410...: the link itself went bad (an expired token is
            // common) - retrying it won't help, a fresh resolve might. 429 is
            // our own relay saying "busy": that one is worth a retry.
            const code = data.response?.code || 0
            if (code >= 400 && code < 500 && code !== 429) return fail(`Playback error (${data.details} ${code})`)
            // A short network drop with video still buffered is not a failure:
            // keep playing and try the network again shortly. Without a buffer,
            // retry with backoff (more patiently once the episode is playing,
            // as a congested link times out too), then the normal fail path.
            // A real stall is handled by the stall watchdog.
            const buffered = bufferedAhead(rangesOf(video.buffered), video.currentTime) > 2
            const tries = everPlayed.current ? NET_RETRIES_PLAYING : 2
            if (buffered || netRetry++ < tries) {
              if (buffered) netRetry = 0
              clearTimeout(netTimer)
              netTimer = setTimeout(() => !cancelled && hls.startLoad(), buffered ? 3000 : Math.min(8000, 1000 * 2 ** (netRetry - 1)))
              return
            }
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetry++ < 2) return hls.recoverMediaError()
          fail(`Playback error (${data.details})`)
        })
        hls.loadSource(src)
        hls.attachMedia(video)
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = src
        video.addEventListener('loadedmetadata', onReady, { once: true })
        video.addEventListener('error', () => fail('This video could not be played'), { once: true })
      } else {
        fail('This browser cannot play HLS video')
      }
    })()

    return () => {
      cancelled = true
      clearTimeout(startTimer)
      clearTimeout(retryTimer)
      clearTimeout(netTimer)
      hlsRef.current?.destroy()
      hlsRef.current = null
      stopMp4Ref.current?.()
      stopMp4Ref.current = null
      if (video) {
        video.removeAttribute('src')
        video.load()
      }
    }
    // onFail/flash are stable enough; re-resolve only on what we play or a retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anilistId, episode, type, retryNonce])

  // Stalls: buffering for a while mid-play. Nudge first (jump a small hole,
  // ask for data again), then reconnect, then move to the next source, so a
  // stuck stream recovers on its own before anyone sees an error.
  useEffect(() => {
    // Only real mid-play stalls: the first load also shows 'waiting' while
    // 'playing' is already set by play(), and is covered by the start timeouts.
    if (!(waiting && playing && status === 'ready' && everPlayed.current)) return
    const nudge = setTimeout(() => {
      const el = videoRef.current
      if (!el) return
      const to = gapJumpTarget(rangesOf(el.buffered), el.currentTime)
      if (to !== null) el.currentTime = to
      hlsRef.current?.startLoad(el.currentTime)
    }, STALL_NUDGE_MS)
    // Data still arriving during the stall = a congested link, not a broken
    // one: reconnecting or switching to an embed wouldn't help, so keep
    // waiting. The slow-link ceiling (buffer readout below) bounds this.
    let since = Date.now()
    let reconnect = null
    const decide = () => {
      if (waitForOnline()) return
      if (lastGrow.current > since || fragBusy.current) {
        since = Date.now()
        // Congested: fetch the next segment at the lowest quality (one
        // fragment; ABR stays on and climbs back when the link allows).
        const hls = hlsRef.current
        const el = videoRef.current
        if (hls && el && !lowered.current && hls.loadLevel > 0) {
          lowered.current = true
          hls.nextAutoLevel = 0
          hls.stopLoad()
          hls.startLoad(el.currentTime)
          flash('Slow connection, lowering quality…')
        } else {
          flash('Slow connection, still buffering…')
        }
        reconnect = setTimeout(decide, STALL_RECONNECT_MS)
        return
      }
      if (autoRetries.current < MAX_AUTO_RETRIES) {
        autoRetries.current += 1
        flash('Still buffering, reconnecting…')
        setRetryNonce((n) => n + 1)
      } else if (onFail) {
        onFail('This source keeps stalling')
      }
    }
    reconnect = setTimeout(decide, STALL_RECONNECT_MS)
    return () => {
      clearTimeout(nudge)
      clearTimeout(reconnect)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, playing, status])

  // Error -> count down, then hand over to the embed fallback.
  useEffect(() => {
    if (status !== 'error' || fallbackIn <= 0) return
    const id = setTimeout(() => {
      if (fallbackIn === 1) onFail?.(error)
      setFallbackIn((n) => n - 1)
    }, 1000)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, fallbackIn])

  const retry = () => setRetryNonce((n) => n + 1)
  const giveUp = () => {
    setFallbackIn(0)
    onFail?.(error || 'Switched source')
  }

  // ── Subtitles ───────────────────────────────────────────────────────────────
  useEffect(() => {
    const opts = extSubs.map((t, i) => ({ key: `ext:${i}`, label: t.lang || `Track ${i + 1}` }))
    setSubOptions((prev) => [...opts, ...prev.filter((o) => !o.key.startsWith('ext:'))])
  }, [extSubs])

  // First time options appear for this episode, pick English (or stay off).
  const subPicked = useRef(false)
  useEffect(() => {
    subPicked.current = false
  }, [anilistId, episode, type, retryNonce])
  useEffect(() => {
    if (subPicked.current || subOptions.length === 0) return
    subPicked.current = true
    const k = defaultSubKey(subOptions)
    setSubKey(k)
    if (k !== 'off') setLastSubKey(k)
  }, [subOptions])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    const [kind, idxStr] = subKey.split(':')
    const idx = Number(idxStr)
    // External tracks are the first textTracks (rendered as <track>s); hls.js
    // adds its own after them and drives them itself.
    Array.from(video.textTracks).forEach((tt, i) => {
      if (i < extSubs.length) tt.mode = kind === 'ext' && i === idx ? 'showing' : 'disabled'
    })
    const hls = hlsRef.current
    if (hls) {
      hls.subtitleDisplay = kind === 'hls'
      hls.subtitleTrack = kind === 'hls' ? idx : -1
    }
  }, [subKey, subOptions, extSubs])

  const pickSub = (k) => {
    setSubKey(k)
    if (k !== 'off') setLastSubKey(k)
  }
  const toggleSubs = () => {
    if (burnedSubs) return flash('Subtitles are part of this video')
    if (subOptions.length === 0) return flash('No subtitles for this source')
    if (subKey !== 'off') {
      pickSub('off')
      flash('Subtitles off')
    } else {
      const k = subOptions.some((o) => o.key === lastSubKey) ? lastSubKey : subOptions[0].key
      pickSub(k)
      flash(`Subtitles: ${subOptions.find((o) => o.key === k)?.label}`)
    }
  }

  useEffect(() => {
    if (hlsRef.current) hlsRef.current.currentLevel = level
  }, [level])

  // ── Volume / speed ──────────────────────────────────────────────────────────
  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    v.volume = volume
    v.muted = muted
    saveVolume(volume, muted)
  }, [volume, muted])
  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = rate
  }, [rate, status])

  // ── Periodic: buffer readout + resume save ─────────────────────────────────
  useEffect(() => {
    const id = setInterval(() => {
      const v = videoRef.current
      if (!v) return
      const ranges = rangesOf(v.buffered)
      const a = bufferedAhead(ranges, v.currentTime)
      setAhead(a)
      setBufEnd(v.currentTime + a)
      let total = 0
      for (const [s, e] of ranges) total += e - s
      if (total > bufTotal.current + 0.05) lastGrow.current = Date.now()
      bufTotal.current = total
      // Slow-link ceiling: trying to play but getting far less than real time.
      // First drop to the lowest quality; if even that can't keep up, offer
      // Retry / another source (no automatic switch: the link is just slow).
      if (!v.paused && everPlayed.current && !offlineNow.current && slowStep.current < 2) {
        const log = slowLog.current
        const prev = log[log.length - 1] || { w: 0, p: 0, t: v.currentTime }
        const d = v.currentTime - prev.t
        log.push({ w: prev.w + 1, p: prev.p + (d > 0 && d < 3 ? d : 0), t: v.currentTime })
        if (log.length > SLOW_WINDOW_S + 5) log.shift()
        if (v.readyState < HTMLMediaElement.HAVE_FUTURE_DATA && tooSlow(log, SLOW_WINDOW_S, SLOW_MIN_PLAYED_S)) {
          slowLog.current = []
          const hls = hlsRef.current
          if (slowStep.current === 0 && hls && hls.loadLevel > 0) {
            slowStep.current = 1
            hls.autoLevelCapping = 0
            hls.nextLevel = 0
            flash('Slow connection, lowering quality')
          } else {
            slowStep.current = 2
            v.pause() // no sound starting up behind the error screen
            setStatus('error')
            setError('Your connection is too slow for this source right now')
            setFallbackIn(0)
          }
        }
      }
      if (!v.paused && v.currentTime > 0) savePos(anilistId, episode, v.currentTime)
    }, 1000)
    return () => clearInterval(id)
  }, [anilistId, episode, flash])

  // ── Fullscreen / PiP state ──────────────────────────────────────────────────
  useEffect(() => {
    const onFs = () => setFullscreen(document.fullscreenElement === rootRef.current)
    document.addEventListener('fullscreenchange', onFs)
    const v = videoRef.current
    const onIn = () => setPip(true)
    const onOut = () => setPip(false)
    v?.addEventListener('enterpictureinpicture', onIn)
    v?.addEventListener('leavepictureinpicture', onOut)
    return () => {
      document.removeEventListener('fullscreenchange', onFs)
      v?.removeEventListener('enterpictureinpicture', onIn)
      v?.removeEventListener('leavepictureinpicture', onOut)
    }
  }, [])

  // ── Autoplay-next countdown ─────────────────────────────────────────────────
  useEffect(() => {
    if (nextIn <= 0) return
    const id = setTimeout(() => {
      if (nextIn === 1) onEnded?.()
      setNextIn((n) => n - 1)
    }, 1000)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nextIn])

  // ── Actions ─────────────────────────────────────────────────────────────────
  const v = () => videoRef.current
  const togglePlay = () => {
    const el = v()
    if (!el || status !== 'ready') return
    if (el.paused || el.ended) {
      setNextIn(0)
      setEnded(false)
      el.play().catch(() => {})
    } else el.pause()
  }
  const seekBy = (delta) => {
    const el = v()
    if (!el || status !== 'ready') return
    el.currentTime = seekTarget(el.currentTime, delta, el.duration)
    flash(`${delta > 0 ? '+' : '−'}${Math.abs(delta)} s`)
  }
  const seekToFraction = (f) => {
    const el = v()
    if (!el || status !== 'ready' || !(el.duration > 0)) return
    el.currentTime = clamp(f, 0, 1) * el.duration
  }
  const changeVolume = (delta) => {
    setVol(({ volume: vol }) => {
      const next = clamp(Math.round((vol + delta) * 100) / 100, 0, 1)
      flash(`Volume ${Math.round(next * 100)}%`)
      return { volume: next, muted: next === 0 }
    })
  }
  const toggleMute = () => setVol((s) => ({ volume: s.volume || 0.5, muted: !s.muted }))
  const toggleFullscreen = () => {
    const root = rootRef.current
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
    else if (root?.requestFullscreen) root.requestFullscreen().catch(() => {})
    else v()?.webkitEnterFullscreen?.() // iOS Safari: video-only fullscreen
  }
  const pipSupported = typeof document !== 'undefined' && document.pictureInPictureEnabled
  const togglePip = async () => {
    if (!pipSupported) return flash('Picture-in-picture is not available here')
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture()
      else await v()?.requestPictureInPicture()
    } catch {
      flash('Picture-in-picture is not available for this video')
    }
  }
  const skipNow = activeSkip(time, intro, outro)
  const doSkip = () => {
    const el = v()
    if (!el || !skipNow) return
    const w = skipNow === 'intro' ? intro : outro
    if (skipNow === 'outro' && hasNext && autoNext) return onEnded?.()
    el.currentTime = Math.min(w.end, el.duration || w.end)
  }
  const goNext = () => {
    if (hasNext) onEnded?.()
  }
  const changeSpeed = (dir) => {
    setRate((r) => {
      const n = stepSpeed(r, dir)
      flash(`Speed ${n}×`)
      return n
    })
  }

  const run = (a) => {
    switch (a.type) {
      case 'toggle':
        return togglePlay()
      case 'seek':
        return seekBy(a.delta)
      case 'seekTo':
        return seekToFraction(a.fraction)
      case 'volume':
        return changeVolume(a.delta)
      case 'mute':
        return toggleMute()
      case 'fullscreen':
        return toggleFullscreen()
      case 'pip':
        return togglePip()
      case 'subs':
        return toggleSubs()
      case 'skip':
        return doSkip()
      case 'next':
        return goNext()
      case 'speed':
        return changeSpeed(a.dir)
      default:
    }
  }

  // Keys only while the player has focus (or is fullscreen, where focus stays
  // inside it). Handled keys stop here, so DetailPage's ← / → episode keys
  // don't also fire.
  const onKeyDown = (e) => {
    if (e.key === 'Escape' && menu) {
      e.preventDefault()
      e.stopPropagation()
      return setMenu(null)
    }
    const t = e.target
    if (keyBelongsToControl(t?.tagName, t?.getAttribute?.('role'), e.key)) {
      if (/^Arrow/.test(e.key) || e.key === ' ') e.stopPropagation()
      return
    }
    const a = keyAction(e)
    if (!a) return
    e.preventDefault()
    e.stopPropagation()
    wake()
    run(a)
  }

  // ── Idle (auto-hide controls) ───────────────────────────────────────────────
  const wake = () => {
    setIdle(false)
    clearTimeout(idleTimer.current)
    idleTimer.current = setTimeout(() => setIdle(true), IDLE_MS)
  }
  useEffect(() => () => clearTimeout(idleTimer.current), [])
  const showControls = !idle || !playing || menu !== null || status !== 'ready'

  // ── Pointer on the video surface: click = play/pause; touch double-tap = seek
  const onSurfacePointerUp = (e) => {
    lastPointer.current = e.pointerType
    if (e.button > 0 || status !== 'ready') return // right/middle click: leave to the browser
    rootRef.current?.focus({ preventScroll: true })
    if (menu) return setMenu(null)
    if (e.pointerType !== 'touch') return togglePlay()
    const rect = e.currentTarget.getBoundingClientRect()
    const zone = tapZone(e.clientX - rect.left, rect.width)
    const now = performance.now()
    const isDouble = now - lastTap.current.t < DOUBLE_TAP_MS && lastTap.current.zone === zone
    lastTap.current = { t: isDouble ? 0 : now, zone }
    if (isDouble && zone !== 'middle') {
      seekBy(zone === 'back' ? -SEEK_STEP : SEEK_STEP)
      setTap((p) => ({ zone, n: (p?.n || 0) + 1 }))
      return
    }
    // Single tap: show/hide the controls (a tap shouldn't pause on a phone).
    if (idle || !playing) wake()
    else {
      clearTimeout(idleTimer.current)
      setIdle(true)
    }
    if (isDouble && zone === 'middle') togglePlay()
  }

  // ── Seek bar ───────────────────────────────────────────────────────────────
  const fracFromEvent = (e) => {
    const r = seekRef.current.getBoundingClientRect()
    return fractionAt(e.clientX, r.left, r.width)
  }
  const onSeekMove = (e) => {
    if (!(duration > 0)) return
    const f = fracFromEvent(e)
    setTip({ x: f, t: f * duration })
    if (scrubbing.current) setTime(f * duration)
  }
  const onSeekDown = (e) => {
    if (status !== 'ready' || !(duration > 0)) return
    scrubbing.current = true
    e.currentTarget.setPointerCapture?.(e.pointerId)
    onSeekMove(e)
  }
  const onSeekUp = (e) => {
    if (!scrubbing.current) return
    scrubbing.current = false
    seekToFraction(fracFromEvent(e))
    if (e.pointerType === 'touch') setTip(null)
  }

  // ── Video element events ───────────────────────────────────────────────────
  const onTimeUpdate = () => {
    // 'play' fires as soon as play() is called, before any data; only a moving
    // playhead means the episode has really started.
    if (v().currentTime > 0) everPlayed.current = true
    if (!scrubbing.current) setTime(v().currentTime)
  }
  const onVideoEnded = () => {
    savePos(anilistId, episode, 0)
    setPlaying(false)
    setEnded(true)
    if (hasNext && autoNext && onEnded) setNextIn(NEXT_COUNTDOWN)
  }

  const played = duration > 0 ? clamp(time / duration, 0, 1) : 0
  const buffered = duration > 0 ? clamp(bufEnd / duration, 0, 1) : 0
  const qualities = qualityOptions(levels)
  const currentQuality =
    level === -1 ? 'Auto' : qualities.find((q) => q.value === level)?.label || 'Auto'
  const subLabel = burnedSubs
    ? 'In video'
    : subKey === 'off'
      ? 'Off'
      : subOptions.find((o) => o.key === subKey)?.label || 'Off'
  const sizeLabel = { s: 'Small', m: 'Medium', l: 'Large', xl: 'Extra large' }

  const back = (
    <MenuItem sub onClick={() => setMenu('main')}>
      ‹ Back
    </MenuItem>
  )

  return (
    <div
      ref={rootRef}
      className="bp-root"
      tabIndex={0}
      role="region"
      aria-label={title ? `Video player: ${title}` : 'Video player'}
      data-playing={playing ? 'true' : 'false'}
      data-loading={status === 'resolving' || status === 'loading' || (waiting && playing) ? 'true' : 'false'}
      data-error={status === 'error' ? 'true' : 'false'}
      data-menu-open={menu ? 'true' : 'false'}
      data-fullscreen={fullscreen ? 'true' : 'false'}
      data-idle={showControls ? 'false' : 'true'}
      data-subsize={subSize}
      data-no-loader
      onKeyDown={onKeyDown}
      onPointerMove={(e) => e.pointerType !== 'touch' && wake()}
      onMouseLeave={() => playing && !menu && setIdle(true)}
    >
      <video
        ref={videoRef}
        className="bp-video"
        playsInline
        crossOrigin="anonymous"
        preload="auto"
        onPlay={() => {
          setPlaying(true)
          setEnded(false)
          wake()
        }}
        onPause={() => setPlaying(false)}
        onWaiting={() => setWaiting(true)}
        onPlaying={() => setWaiting(false)}
        onCanPlay={() => setWaiting(false)}
        onTimeUpdate={onTimeUpdate}
        onSeeked={onTimeUpdate}
        onDurationChange={() => setDuration(v().duration || 0)}
        onLoadedMetadata={() => setDuration(v().duration || 0)}
        onEnded={onVideoEnded}
      >
        {extSubs.map((t) => (
          <track key={t.url} kind="subtitles" src={t.url} label={t.lang} srcLang={t.lang} />
        ))}
      </video>

      {/* Click / tap surface (under the controls) */}
      <div
        className="bp-surface"
        onPointerUp={onSurfacePointerUp}
        onDoubleClick={() => {
          // Mouse double-click = fullscreen; a touch double-tap seeks instead.
          if (lastPointer.current !== 'touch' && status === 'ready') toggleFullscreen()
        }}
      />

      {tap && (
        <div key={tap.n} className="bp-tap" data-zone={tap.zone} aria-hidden="true">
          {tap.zone === 'back' ? `−${SEEK_STEP} s` : `+${SEEK_STEP} s`}
        </div>
      )}

      {(status === 'resolving' || status === 'loading' || (status === 'ready' && waiting && playing)) && (
        <div className="bp-overlay" data-kind="loading" role="status">
          <span className="spinner" />
          <span>{status === 'resolving' ? 'Finding the stream…' : status === 'loading' ? 'Loading video…' : 'Buffering…'}</span>
        </div>
      )}

      {status === 'error' && (
        <div className="bp-overlay" data-kind="error" role="alert">
          <p>⚠ {error}</p>
          <div className="bp-overlay-actions">
            <button type="button" className="bp-btn bp-retry" onClick={retry}>
              Retry
            </button>
            {onFail && (
              <button type="button" className="bp-btn bp-next-source" onClick={giveUp}>
                Try another source
              </button>
            )}
          </div>
          {fallbackIn > 0 && <p className="bp-overlay-hint">Switching source in {fallbackIn} s…</p>}
        </div>
      )}

      {status === 'ready' && !playing && !ended && !waiting && (
        <button type="button" className="bp-btn bp-bigplay" aria-label="Play" onClick={togglePlay}>
          <IconPlay />
        </button>
      )}

      {skipNow && status === 'ready' && (
        <button type="button" className="bp-btn bp-skip" onClick={doSkip}>
          <IconSkip /> {skipNow === 'intro' ? 'Skip intro' : hasNext && autoNext ? 'Next episode' : 'Skip outro'}
        </button>
      )}

      {ended && (
        <div className="bp-next" role="dialog" aria-label="Episode finished">
          {nextIn > 0 ? (
            <>
              <p>Next episode in {nextIn} s</p>
              <div className="bp-overlay-actions">
                <button type="button" className="bp-btn" onClick={() => { setNextIn(0); onEnded?.() }}>
                  <IconNext /> Play now
                </button>
                <button type="button" className="bp-btn" onClick={() => setNextIn(0)}>
                  Cancel
                </button>
              </div>
            </>
          ) : (
            <div className="bp-overlay-actions">
              <button type="button" className="bp-btn" onClick={togglePlay}>
                ↺ Watch again
              </button>
              {hasNext && (
                <button type="button" className="bp-btn" onClick={goNext}>
                  <IconNext /> Next episode
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {toast && (
        <div className="bp-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}

      {/* Control bar */}
      <div className="bp-bar" aria-hidden={showControls ? undefined : 'true'}>
        <div
          ref={seekRef}
          className="bp-seek"
          role="slider"
          tabIndex={status === 'ready' ? 0 : -1}
          aria-label="Seek"
          aria-valuemin={0}
          aria-valuemax={Math.floor(duration) || 0}
          aria-valuenow={Math.floor(time)}
          aria-valuetext={`${formatTime(time)} of ${formatTime(duration)}`}
          style={{ '--bp-played': played, '--bp-buffered': buffered }}
          onPointerDown={onSeekDown}
          onPointerMove={onSeekMove}
          onPointerUp={onSeekUp}
          onPointerCancel={() => (scrubbing.current = false)}
          onPointerLeave={() => !scrubbing.current && setTip(null)}
          onKeyDown={(e) => {
            const a =
              e.key === 'ArrowLeft' || e.key === 'ArrowDown'
                ? -5
                : e.key === 'ArrowRight' || e.key === 'ArrowUp'
                  ? 5
                  : e.key === 'PageDown'
                    ? -60
                    : e.key === 'PageUp'
                      ? 60
                      : null
            if (e.key === 'Home' || e.key === 'End') {
              e.preventDefault()
              e.stopPropagation()
              return seekToFraction(e.key === 'Home' ? 0 : 1)
            }
            if (a === null) return
            e.preventDefault()
            e.stopPropagation()
            seekBy(a)
          }}
        >
          <div className="bp-seek-track">
            <div className="bp-seek-buffered" />
            <div className="bp-seek-played" />
            {intro && duration > 0 && (
              <div
                className="bp-seek-mark"
                data-kind="intro"
                style={{ '--bp-mark-start': intro.start / duration, '--bp-mark-end': Math.min(intro.end, duration) / duration }}
              />
            )}
            {outro && duration > 0 && (
              <div
                className="bp-seek-mark"
                data-kind="outro"
                style={{ '--bp-mark-start': outro.start / duration, '--bp-mark-end': Math.min(outro.end, duration) / duration }}
              />
            )}
            <div className="bp-seek-thumb" />
          </div>
          {tip && (
            <div className="bp-seek-tip" style={{ '--bp-tip-x': tip.x }} aria-hidden="true">
              {formatTime(tip.t)}
            </div>
          )}
        </div>

        <div className="bp-row">
          <button
            type="button"
            className="bp-btn bp-play"
            aria-label={playing ? 'Pause (K)' : 'Play (K)'}
            onClick={togglePlay}
          >
            {playing ? <IconPause /> : <IconPlay />}
          </button>
          <button type="button" className="bp-btn bp-back10" aria-label="Back 10 seconds (J)" onClick={() => seekBy(-SEEK_STEP)}>
            <IconBack10 />
          </button>
          <button type="button" className="bp-btn bp-fwd10" aria-label="Forward 10 seconds (L)" onClick={() => seekBy(SEEK_STEP)}>
            <IconFwd10 />
          </button>
          {hasNext && (
            <button type="button" className="bp-btn bp-nextep" aria-label="Next episode (Shift+N)" onClick={goNext}>
              <IconNext />
            </button>
          )}
          <div className="bp-volume">
            <button
              type="button"
              className="bp-btn bp-mute"
              aria-label={muted || volume === 0 ? 'Unmute (M)' : 'Mute (M)'}
              onClick={toggleMute}
            >
              {muted || volume === 0 ? <IconMute /> : <IconVolume />}
            </button>
            <input
              type="range"
              className="bp-volume-slider"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              aria-label="Volume"
              onChange={(e) => {
                const n = Number(e.target.value)
                setVol({ volume: n, muted: n === 0 })
              }}
            />
          </div>
          <span className="bp-time">
            {formatTime(time)} <span className="bp-time-sep">/</span> {formatTime(duration)}
          </span>
          <span className="bp-spacer" />
          <span className="bp-buffer-readout" title="Video already downloaded ahead of you">
            {Math.round(ahead)} s ahead
          </span>
          <button
            type="button"
            className="bp-btn bp-subs"
            aria-label={`Subtitles: ${subLabel} (C)`}
            aria-pressed={subKey !== 'off' || burnedSubs}
            disabled={!burnedSubs && subOptions.length === 0}
            title={burnedSubs ? 'Subtitles are part of this video' : subOptions.length ? '' : 'No subtitles for this source'}
            onClick={toggleSubs}
          >
            <IconSubtitles />
          </button>
          <div className="bp-menu-wrap">
            <button
              type="button"
              className="bp-btn bp-settings"
              aria-label="Settings"
              aria-haspopup="menu"
              aria-expanded={Boolean(menu)}
              onClick={() => setMenu((m) => (m ? null : 'main'))}
            >
              <IconSettings />
            </button>
            {menu && (
              <div className="bp-menu" role="menu" data-page={menu}>
                {menu === 'main' && (
                  <>
                    <MenuItem sub onClick={() => setMenu('quality')}>
                      Quality <span className="bp-menu-value">{levels.length ? currentQuality : provider.match(/\d{3,4}p/)?.[0] || 'Auto'}</span>
                    </MenuItem>
                    <MenuItem sub onClick={() => setMenu('speed')}>
                      Speed <span className="bp-menu-value">{rate === 1 ? 'Normal' : `${rate}×`}</span>
                    </MenuItem>
                    <MenuItem sub onClick={() => setMenu('subs')}>
                      Subtitles <span className="bp-menu-value">{subLabel}</span>
                    </MenuItem>
                    {!burnedSubs && (
                      <MenuItem sub onClick={() => setMenu('size')}>
                        Subtitle size <span className="bp-menu-value">{sizeLabel[subSize]}</span>
                      </MenuItem>
                    )}
                    {sources.length > 1 && (
                      <MenuItem sub onClick={() => setMenu('source')}>
                        Source <span className="bp-menu-value">{sources.find((s) => s.key === currentSource)?.label || ''}</span>
                      </MenuItem>
                    )}
                    <MenuItem
                      checked={autoNext}
                      onClick={() => setSettings({ autoNext: !autoNext })}
                    >
                      Autoplay next <span className="bp-menu-value">{autoNext ? 'On' : 'Off'}</span>
                    </MenuItem>
                    <MenuItem sub onClick={() => setMenu('keys')}>
                      Keyboard shortcuts
                    </MenuItem>
                  </>
                )}
                {menu === 'quality' && (
                  <>
                    {back}
                    {levels.length === 0 ? (
                      <p className="bp-menu-note">This source has one quality ({provider.match(/\d{3,4}p/)?.[0] || 'fixed'}).</p>
                    ) : (
                      <>
                        <MenuItem checked={level === -1} onClick={() => setLevel(-1)}>
                          Auto
                        </MenuItem>
                        {qualities.map((q) => (
                          <MenuItem key={q.value} checked={level === q.value} onClick={() => setLevel(q.value)}>
                            {q.label}
                          </MenuItem>
                        ))}
                      </>
                    )}
                  </>
                )}
                {menu === 'speed' && (
                  <>
                    {back}
                    {SPEEDS.map((s) => (
                      <MenuItem key={s} checked={rate === s} onClick={() => setRate(s)}>
                        {s === 1 ? 'Normal' : `${s}×`}
                      </MenuItem>
                    ))}
                  </>
                )}
                {menu === 'subs' && (
                  <>
                    {back}
                    {burnedSubs ? (
                      <p className="bp-menu-note">Subtitles are part of this video and can’t be turned off.</p>
                    ) : subOptions.length === 0 ? (
                      <p className="bp-menu-note">This source has no subtitle tracks.</p>
                    ) : (
                      <>
                        <MenuItem checked={subKey === 'off'} onClick={() => pickSub('off')}>
                          Off
                        </MenuItem>
                        {subOptions.map((o) => (
                          <MenuItem key={o.key} checked={subKey === o.key} onClick={() => pickSub(o.key)}>
                            {o.label}
                          </MenuItem>
                        ))}
                      </>
                    )}
                  </>
                )}
                {menu === 'size' && !burnedSubs && (
                  <>
                    {back}
                    {SUB_SIZES.map((s) => (
                      <MenuItem key={s} checked={subSize === s} onClick={() => setSettings({ subSize: s })}>
                        {sizeLabel[s]}
                      </MenuItem>
                    ))}
                  </>
                )}
                {menu === 'source' && (
                  <>
                    {back}
                    {sources.map((s) => (
                      <MenuItem
                        key={s.key}
                        checked={s.key === currentSource}
                        onClick={() => {
                          setMenu(null)
                          if (s.key !== currentSource) onSource?.(s.key)
                        }}
                      >
                        {s.label}
                      </MenuItem>
                    ))}
                  </>
                )}
                {menu === 'keys' && (
                  <>
                    {back}
                    <dl className="bp-keys">
                      {SHORTCUTS.map(([k, d]) => (
                        <div key={k}>
                          <dt>{k}</dt>
                          <dd>{d}</dd>
                        </div>
                      ))}
                    </dl>
                  </>
                )}
              </div>
            )}
          </div>
          <button
            type="button"
            className="bp-btn bp-pip"
            aria-label={pip ? 'Exit picture-in-picture (P)' : 'Picture-in-picture (P)'}
            aria-pressed={pip}
            hidden={!pipSupported}
            onClick={togglePip}
          >
            <IconPip />
          </button>
          <button
            type="button"
            className="bp-btn bp-fullscreen"
            aria-label={fullscreen ? 'Exit fullscreen (F)' : 'Fullscreen (F)'}
            onClick={toggleFullscreen}
          >
            {fullscreen ? <IconExitFullscreen /> : <IconFullscreen />}
          </button>
        </div>
      </div>
    </div>
  )
}
