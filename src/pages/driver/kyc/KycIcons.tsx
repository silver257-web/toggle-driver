// Inline SVG icons for the rebuilt KYC flow (2026-12-08).
// Thin line icons, stroke currentColor, stroke-width 1.8,
// viewBox 0 0 24 24. No icon library, no Lucide — the site rule
// is custom SVGs only.
//
// Export shape (for sibling agents): ONE component, `KycIcon`,
// taking a `name` prop from `KycIconName`. Usage:
//   import { KycIcon } from './KycIcons'
//   <KycIcon name="id" />
// An optional `className` is passed through to the <svg> for
// sizing; the default size is 24x24. The step icons in types.ts
// (KycStepIcon: 'id' | 'car' | 'camera' | 'doc') are a subset of
// these names. 'address' is a map pin and 'pen' a pen nib, drawn
// for the Step 1 Address and e-signature screens.

export type KycIconName =
  | 'id'
  | 'car'
  | 'camera'
  | 'doc'
  | 'clock'
  | 'upload'
  | 'back'
  | 'menu'
  | 'help'
  | 'eye'
  | 'eyeOff'
  | 'calendar'
  | 'check'
  | 'pen'
  | 'address'

const PATHS: Record<KycIconName, React.ReactNode> = {
  id: (
    <>
      <rect x="2.5" y="5" width="19" height="14" rx="2" />
      <circle cx="8" cy="11" r="2" />
      <path d="M5.5 15.8c.5-1.4 1.4-2.1 2.5-2.1s2 .7 2.5 2.1" />
      <path d="M14.5 9.5h4" />
      <path d="M14.5 13h4" />
    </>
  ),
  car: (
    <>
      <path d="M5 12.5 6.6 7a2 2 0 0 1 1.9-1.3h7a2 2 0 0 1 1.9 1.3L19 12.5" />
      <rect x="3" y="12.5" width="18" height="4.5" rx="1" />
      <circle cx="7.5" cy="17.5" r="1.7" />
      <circle cx="16.5" cy="17.5" r="1.7" />
    </>
  ),
  camera: (
    <>
      <rect x="3" y="7" width="18" height="13" rx="2" />
      <path d="M8.5 7 10 4.5h4L15.5 7" />
      <circle cx="12" cy="13" r="3.5" />
    </>
  ),
  doc: (
    <>
      <path d="M14 2.5H6a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8.5z" />
      <path d="M14 2.5v6h6" />
      <path d="M9 13.5h6" />
      <path d="M9 17h6" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  upload: (
    <>
      <path d="M12 16V4" />
      <path d="M6 10l6-6 6 6" />
      <path d="M4 20h16" />
    </>
  ),
  back: (
    <>
      <path d="M19 12H5" />
      <path d="M11 6l-6 6 6 6" />
    </>
  ),
  menu: (
    <>
      <path d="M4 6.5h16" />
      <path d="M4 12h16" />
      <path d="M4 17.5h16" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.6 9.2a2.5 2.5 0 1 1 3.4 2.3c-.8.3-1 .9-1 1.7" />
      <path d="M12 17h.01" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.6" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M9.9 5.4A9.8 9.8 0 0 1 12 5.3c6 0 9.5 6.7 9.5 6.7a16.6 16.6 0 0 1-3.1 4" />
      <path d="M6.6 6.4A16 16 0 0 0 2.5 12S6 18.7 12 18.7c1.4 0 2.7-.3 3.9-.9" />
      <path d="M9.9 9.9a2.6 2.6 0 0 0 3.7 3.7" />
      <path d="M4 4l16 16" />
    </>
  ),
  calendar: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M3 10h18" />
      <path d="M8 3v4" />
      <path d="M16 3v4" />
    </>
  ),
  check: <path d="M4.5 12.5l5 5L19.5 7" />,
  pen: (
    <>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" />
    </>
  ),
  address: (
    <>
      <path d="M12 21s-7-5.6-7-11a7 7 0 0 1 14 0c0 5.4-7 11-7 11z" />
      <circle cx="12" cy="10" r="2.5" />
    </>
  ),
}

export function KycIcon({
  name,
  className,
}: {
  name: KycIconName
  className?: string
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={24}
      height={24}
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {PATHS[name]}
    </svg>
  )
}
