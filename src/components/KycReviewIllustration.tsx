// KYC "under review" illustration (2026-12-08) — redrawn from the
// sample Ann sent (the real Toggle Driver review page): an ID card
// with a photo and lines, a magnifying glass over its bottom-right
// corner, on a large pale-blue circle. Drawn in the project's own
// icon style — flat blue/teal with navy outlines, never an icon
// library and never a copied image asset.

export default function KycReviewIllustration() {
  return (
    <svg
      className="kyc-review-illustration"
      viewBox="0 0 320 260"
      role="img"
      aria-label="Identity card being reviewed with a magnifying glass"
    >
      {/* Pale circle backdrop */}
      <circle cx="160" cy="122" r="112" fill="#eaf3fb" />
      {/* Stacked card behind, offset down-right */}
      <rect
        x="86"
        y="62"
        width="168"
        height="112"
        rx="8"
        fill="#216cff"
      />
      {/* The ID card */}
      <rect
        x="72"
        y="48"
        width="168"
        height="112"
        rx="8"
        fill="#ffffff"
        stroke="#0c3c92"
        strokeWidth="2.5"
      />
      {/* Card header band */}
      <path
        d="M80 48 h152 a8 8 0 0 1 8 8 v18 H72 v-18 a8 8 0 0 1 8 -8 z"
        fill="#216cff"
      />
      {/* Photo box */}
      <rect
        x="90"
        y="90"
        width="54"
        height="54"
        fill="#ffffff"
        stroke="#0c3c92"
        strokeWidth="2"
      />
      {/* Person: shoulders */}
      <path
        d="M98 144 v-4 c0 -9 8 -14 19 -14 s19 5 19 14 v4 z"
        fill="#216cff"
        stroke="#0c3c92"
        strokeWidth="2"
      />
      {/* Person: head */}
      <circle
        cx="117"
        cy="113"
        r="12.5"
        fill="#ffffff"
        stroke="#0c3c92"
        strokeWidth="2"
      />
      {/* Person: hair cap */}
      <path
        d="M104.5 114 A12.5 12.5 0 0 1 129.5 114 C126 110 122 109 117 109 C112 109 108 110 104.5 114 Z"
        fill="#0c3c92"
      />
      {/* Person: eyes + smile */}
      <circle cx="112" cy="114" r="1.4" fill="#0c3c92" />
      <circle cx="122" cy="114" r="1.4" fill="#0c3c92" />
      <path
        d="M113 119 a5 4 0 0 0 8 0"
        fill="none"
        stroke="#0c3c92"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      {/* Card text: name bar + lines */}
      <rect x="158" y="92" width="64" height="9" rx="4.5" fill="#79a7ff" />
      <line
        x1="158"
        y1="112"
        x2="222"
        y2="112"
        stroke="#0c3c92"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <line
        x1="158"
        y1="124"
        x2="214"
        y2="124"
        stroke="#0c3c92"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <line
        x1="158"
        y1="136"
        x2="222"
        y2="136"
        stroke="#0c3c92"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <line
        x1="158"
        y1="148"
        x2="200"
        y2="148"
        stroke="#0c3c92"
        strokeWidth="2"
        strokeLinecap="round"
      />
      {/* Magnifying glass: handle first, lens over it */}
      <line
        x1="242"
        y1="166"
        x2="268"
        y2="192"
        stroke="#0c3c92"
        strokeWidth="9"
        strokeLinecap="round"
      />
      <circle
        cx="224"
        cy="148"
        r="30"
        fill="#ffffff"
        fillOpacity="0.88"
        stroke="#0c3c92"
        strokeWidth="4.5"
      />
    </svg>
  )
}
