// Loading screen (2026-12-07): the round blue toggle mark from the
// logo, turning — just the mark, no wordmark, no text. Used by the
// route guards while the session / access is still loading, in place
// of the old bare "Loading…" page.
//
// size 'page' (default) is the full-page 64px spinner for the route
// guards. size 'sm' is the small 24px inline spinner for loading
// states inside an already-loaded page (page content loaders, map,
// field hints, camera start, busy buttons) — same 1s spin, never a
// full-page spinner there.

import toggleMark from '../assets/toggle-mark.png'

interface LoadingScreenProps {
  size?: 'page' | 'sm'
}

export default function LoadingScreen({ size = 'page' }: LoadingScreenProps) {
  if (size === 'sm') {
    return (
      <span className="loading-inline">
        <img
          className="loading-mark loading-mark-sm"
          src={toggleMark}
          alt=""
          aria-hidden="true"
        />
      </span>
    )
  }
  return (
    <div className="gate-loading">
      <img
        className="loading-mark"
        src={toggleMark}
        alt=""
        aria-hidden="true"
      />
    </div>
  )
}
