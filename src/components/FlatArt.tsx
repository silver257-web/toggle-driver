// FlatArt — flat illustration icons in the Toggle Driver app's style:
// flat blue/teal fills, navy #0c3c92 outlines, yellow toggle accents
// where the app uses them. Same treatment as Ann's custom SVGs
// (car.svg, Delivery__1.svg, Shopping-and-Delivery__1.svg).
// No icon sets, no photographs.

type ArtProps = {
  width?: number
  height?: number
}

// Yellow 6-point toggle, the app's brand mark.
export function ToggleMark({ width = 20, height = 20 }: ArtProps) {
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 24 24"
      fill="#ffc220"
      aria-hidden="true"
    >
      <path d="M12 1 L14.1 8.4 L21 6.5 L15.6 12 L21 17.5 L14.1 15.6 L12 23 L9.9 15.6 L3 17.5 L8.4 12 L3 6.5 L9.9 8.4 Z" />
    </svg>
  )
}

// Storefront with the toggle above it — empty-state art for offers.
export function StorefrontArt({ width = 180, height = 108 }: ArtProps) {
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 200 120"
      fill="none"
      aria-hidden="true"
    >
      <g transform="translate(88,0)">
        <path d="M12 1 L14.1 8.4 L21 6.5 L15.6 12 L21 17.5 L14.1 15.6 L12 23 L9.9 15.6 L3 17.5 L8.4 12 L3 6.5 L9.9 8.4 Z" fill="#ffc220" />
      </g>
      {/* building */}
      <rect x="30" y="44" width="140" height="66" rx="4" fill="#216cff" stroke="#0c3c92" strokeWidth="3" />
      {/* awning */}
      <path d="M22 44 h156 v14 a8 8 0 0 1 -8 8 h-140 a8 8 0 0 1 -8 -8 z" fill="#00cbb7" stroke="#0c3c92" strokeWidth="3" />
      <path d="M58 44 v22 M100 44 v22 M142 44 v22" stroke="#0c3c92" strokeWidth="2" />
      {/* door */}
      <rect x="86" y="72" width="28" height="38" rx="3" fill="#fff" stroke="#0c3c92" strokeWidth="3" />
      <circle cx="108" cy="92" r="2.5" fill="#0c3c92" />
      {/* windows */}
      <rect x="42" y="72" width="28" height="22" rx="3" fill="#eaf3fb" stroke="#0c3c92" strokeWidth="3" />
      <rect x="130" y="72" width="28" height="22" rx="3" fill="#eaf3fb" stroke="#0c3c92" strokeWidth="3" />
      {/* ground line */}
      <path d="M18 110 h164" stroke="#0c3c92" strokeWidth="3" strokeLinecap="round" />
    </svg>
  )
}

// House with a tree — empty-state art for trip history.
export function HouseArt({ width = 180, height = 108 }: ArtProps) {
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 200 120"
      fill="none"
      aria-hidden="true"
    >
      {/* tree */}
      <rect x="152" y="76" width="8" height="34" fill="#0c3c92" />
      <circle cx="156" cy="62" r="22" fill="#00cbb7" stroke="#0c3c92" strokeWidth="3" />
      <circle cx="140" cy="72" r="12" fill="#00cbb7" stroke="#0c3c92" strokeWidth="3" />
      {/* house */}
      <path d="M28 66 L76 26 L124 66 Z" fill="#ffc220" stroke="#0c3c92" strokeWidth="3" strokeLinejoin="round" />
      <rect x="40" y="64" width="72" height="46" fill="#216cff" stroke="#0c3c92" strokeWidth="3" />
      {/* door */}
      <rect x="68" y="80" width="20" height="30" rx="3" fill="#fff" stroke="#0c3c92" strokeWidth="3" />
      {/* window */}
      <rect x="48" y="74" width="16" height="16" rx="2" fill="#eaf3fb" stroke="#0c3c92" strokeWidth="3" />
      {/* ground line */}
      <path d="M18 110 h164" stroke="#0c3c92" strokeWidth="3" strokeLinecap="round" />
    </svg>
  )
}

// White arrow inside a blue circle, as on the app's START button.
export function ArrowCircle({ width = 20, height = 20 }: ArtProps) {
  return (
    <svg
      className="arrow-circle"
      width={width}
      height={height}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="11" fill="#0071dc" stroke="#fff" strokeWidth="1.5" />
      <path d="M9 7 L14 12 L9 17" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
