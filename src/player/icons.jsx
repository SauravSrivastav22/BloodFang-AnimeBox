// Player icons. Placeholders (text glyphs) until Pixel's original inline SVGs
// replace them. Each takes { className } and is hidden from screen readers:
// the button around it carries the aria-label.

export function IconPlay({ className }) {
  return (
    <span className={className} aria-hidden="true">
      ▶
    </span>
  )
}

export function IconPause({ className }) {
  return (
    <span className={className} aria-hidden="true">
      ❚❚
    </span>
  )
}

export function IconVolume({ className }) {
  return (
    <span className={className} aria-hidden="true">
      🔊
    </span>
  )
}

export function IconMute({ className }) {
  return (
    <span className={className} aria-hidden="true">
      🔇
    </span>
  )
}

export function IconFullscreen({ className }) {
  return (
    <span className={className} aria-hidden="true">
      ⛶
    </span>
  )
}

export function IconExitFullscreen({ className }) {
  return (
    <span className={className} aria-hidden="true">
      🗗
    </span>
  )
}

export function IconPip({ className }) {
  return (
    <span className={className} aria-hidden="true">
      ⧉
    </span>
  )
}

export function IconSettings({ className }) {
  return (
    <span className={className} aria-hidden="true">
      ⚙
    </span>
  )
}

export function IconSubtitles({ className }) {
  return (
    <span className={className} aria-hidden="true">
      CC
    </span>
  )
}

export function IconSkip({ className }) {
  return (
    <span className={className} aria-hidden="true">
      ⏭
    </span>
  )
}

export function IconNext({ className }) {
  return (
    <span className={className} aria-hidden="true">
      ⏵⏵
    </span>
  )
}

export function IconBack10({ className }) {
  return (
    <span className={className} aria-hidden="true">
      ↺10
    </span>
  )
}

export function IconFwd10({ className }) {
  return (
    <span className={className} aria-hidden="true">
      10↻
    </span>
  )
}
