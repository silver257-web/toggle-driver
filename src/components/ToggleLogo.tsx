import { Link } from 'react-router-dom'
import logoDark from '../assets/toggle-driver-logo-dark.png'
import logoWhite from '../assets/toggle-driver-logo-white.png'

interface ToggleLogoProps {
  /** 'dark' = blue toggle + black text, for light surfaces;
   *  'white' = all-white lockup, for the blue/navy bars. */
  variant?: 'dark' | 'white'
  /** Rendered height in px; width follows the lockup's 5:1 ratio. */
  height?: number
  /** Where the logo links to. Default '/' (the homepage); the driver
   *  portal passes '/driver' and the admin passes '/admin', so the
   *  logo always goes to the home of the section you are in. */
  to?: string
}

/** The official Toggle Driver lockup, derived from the logo Ann
 * uploaded 2026-12-03 (blue 6-spoke toggle + "Toggle Driver").
 * The white background of the uploaded JPG was removed, so the
 * lockup sits cleanly on any surface — no white box on blue.
 *
 * NOTE: the height is set with an inline style, not just the img
 * height attribute — Tailwind's preflight sets `img { height: auto }`,
 * which overrides the attribute and rendered the lockup at its
 * natural 400x80 in every location (the "way too big" logo, 2026-12-04).
 * An inline style beats the preflight rule, so the height applies.
 *
 * Heights match the OLD logo's size at b83b418 (toggle mark + wordmark):
 * nav 36, footer/sidebars 32, topbars 28, auth band 28. The lockup is
 * 5:1 (400x80), so at those heights its width ≈ the old brand's total
 * footprint (e.g. nav: 36 tall x 180 wide, vs the old 36px toggle +
 * "Toggle Driver" text). The auth band's old logo was a lone 56px toggle
 * with no wordmark, so no wide-lockup height reproduces it exactly —
 * 28 there matches the "Sign in" heading height and keeps the lockup
 * modest in the 480px column. */
export default function ToggleLogo({
  variant = 'dark',
  height = 32,
  to = '/',
}: ToggleLogoProps) {
  return (
    <Link to={to} className="site-logo-link" aria-label="Toggle Driver — home">
      <img
        src={variant === 'white' ? logoWhite : logoDark}
        alt="Toggle Driver"
        height={height}
        style={{ height }}
        className="site-logo"
      />
    </Link>
  )
}
