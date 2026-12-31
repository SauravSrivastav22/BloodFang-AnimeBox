// BloodFang player icons: original inline SVGs, 24x24 grid, drawn with
// currentColor so player.css controls the colour. Decorative only: every
// button that uses one carries its own aria-label.

function Svg({ className, children }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  )
}

const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
}

export const IconPlay = ({ className }) => (
  <Svg className={className}>
    <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" />
  </Svg>
)

export const IconPause = ({ className }) => (
  <Svg className={className}>
    <rect x="6" y="5" width="4" height="14" rx="1.2" />
    <rect x="14" y="5" width="4" height="14" rx="1.2" />
  </Svg>
)

export const IconVolume = ({ className }) => (
  <Svg className={className}>
    <path d="M4 9.5h3.2L12 5.6v12.8l-4.8-3.9H4z" />
    <path {...stroke} d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11" />
  </Svg>
)

export const IconMute = ({ className }) => (
  <Svg className={className}>
    <path d="M4 9.5h3.2L12 5.6v12.8l-4.8-3.9H4z" />
    <path {...stroke} d="M16 9.5l5 5M21 9.5l-5 5" />
  </Svg>
)

export const IconFullscreen = ({ className }) => (
  <Svg className={className}>
    <path {...stroke} d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4" />
  </Svg>
)

export const IconExitFullscreen = ({ className }) => (
  <Svg className={className}>
    <path {...stroke} d="M8 4v4H4M16 4v4h4M8 20v-4H4M16 20v-4h4" />
  </Svg>
)

export const IconPip = ({ className }) => (
  <Svg className={className}>
    <rect {...stroke} x="3" y="5" width="18" height="14" rx="2" />
    <rect x="12" y="11.5" width="7" height="5.5" rx="1" />
  </Svg>
)

export const IconSettings = ({ className }) => (
  <Svg className={className}>
    <path
      {...stroke}
      d="M12 3.5l1.6 2.3 2.8-.4.9 2.7 2.6 1.1-.6 2.8 1.6 2.3-2.3 1.6.1 2.8-2.8.4-1.4 2.4-2.5-1.3-2.5 1.3-1.4-2.4-2.8-.4.1-2.8L3.1 14l1.6-2.3-.6-2.8 2.6-1.1.9-2.7 2.8.4z"
    />
    <circle {...stroke} cx="12" cy="12" r="3" />
  </Svg>
)

export const IconSubtitles = ({ className }) => (
  <Svg className={className}>
    <rect {...stroke} x="3" y="5" width="18" height="14" rx="2.5" />
    <path {...stroke} d="M7 13h4M13 13h4M7 16h7" />
  </Svg>
)

export const IconSkip = ({ className }) => (
  <Svg className={className}>
    <path d="M5 6.2v11.6a.8.8 0 0 0 1.25.66L14 13v4.8a.8.8 0 0 0 1.25.66l7-5.8a.8.8 0 0 0 0-1.32l-7-5.8A.8.8 0 0 0 14 6.2V11L6.25 5.54A.8.8 0 0 0 5 6.2z" />
  </Svg>
)

export const IconNext = ({ className }) => (
  <Svg className={className}>
    <path d="M6 5.8v12.4a.9.9 0 0 0 1.4.75l9-6.2a.9.9 0 0 0 0-1.5l-9-6.2A.9.9 0 0 0 6 5.8z" />
    <rect x="17" y="5" width="2.6" height="14" rx="1" />
  </Svg>
)

export const IconBack10 = ({ className }) => (
  <Svg className={className}>
    <path {...stroke} d="M5 12a7 7 0 1 0 2.1-5" />
    <path d="M4 3.5v5.2h5.2z" />
    <text x="12" y="15.2" fontSize="7" fontWeight="700" textAnchor="middle" fontFamily="system-ui, sans-serif">10</text>
  </Svg>
)

export const IconFwd10 = ({ className }) => (
  <Svg className={className}>
    <path {...stroke} d="M19 12a7 7 0 1 1-2.1-5" />
    <path d="M20 3.5v5.2h-5.2z" />
    <text x="12" y="15.2" fontSize="7" fontWeight="700" textAnchor="middle" fontFamily="system-ui, sans-serif">10</text>
  </Svg>
)
