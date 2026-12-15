// The Toggle Driver toggle mark — the round blue 6-spoke toggle from
// Ann's logo, drawn as inline SVG so it can be used at any size
// (map pins, trip-card icons) without an image file. Same flat
// style as the site's custom SVGs: no icon library.

export default function ToggleMark({
  size = 24,
  className,
}: {
  size?: number
  className?: string
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <g
        stroke="currentColor"
        strokeWidth={2.6}
        strokeLinecap="round"
      >
        <path d="M12 3.5 V9" />
        <path d="M12 15 V20.5" />
        <path d="M4.2 7.5 L9 10.2" />
        <path d="M15 13.8 L19.8 16.5" />
        <path d="M4.2 16.5 L9 13.8" />
        <path d="M15 10.2 L19.8 7.5" />
      </g>
      <circle cx="12" cy="12" r="2.1" fill="currentColor" stroke="none" />
    </svg>
  )
}
