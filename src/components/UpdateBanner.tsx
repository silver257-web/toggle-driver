import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'

// Update banner (2026-12-12). Phones keep an already-open or
// restored tab alive across deploys, so a driver/admin can sit on
// stale code indefinitely — the page never asks for the new build
// until a manual refresh. This checker polls /version.json (the
// build id emitted by vite.config.ts) on mount, every 5 minutes,
// when the tab comes back to the front, on window focus, and on
// bfcache restore. On a mismatch it shows a slim banner with a
// Refresh pill.
//
// BANNER ONLY (Ann's decision, 2026-12-12): the page never
// refreshes itself, on any route, under any conditions. The
// person taps Refresh when they are ready — so nobody is ever
// interrupted mid-task, mid-form, or mid-dialog. Dismissing the
// banner hides it until the next check cycle or route change,
// when it re-shows (still manual Refresh only).

const CHECK_INTERVAL_MS = 5 * 60 * 1000
const CHECK_TIMEOUT_MS = 10 * 1000

export default function UpdateBanner() {
  const location = useLocation()
  const [availableBuild, setAvailableBuild] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const checkingRef = useRef(false)
  const pendingReshowRef = useRef(false)

  const check = useCallback(async (reshow: boolean) => {
    if (checkingRef.current) {
      // A check is already in flight; remember the reshow request
      // so a dismiss is still honoured when it lands.
      if (reshow) pendingReshowRef.current = true
      return
    }
    checkingRef.current = true
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS)
    try {
      const response = await fetch(`/version.json?t=${Date.now()}`, {
        cache: 'no-store',
        signal: controller.signal,
      })
      if (!response.ok) return
      const data = (await response.json()) as { buildId?: unknown }
      if (typeof data.buildId !== 'string' || data.buildId === '') return
      if (data.buildId === __BUILD_ID__) {
        setAvailableBuild(null)
        return
      }
      setAvailableBuild(data.buildId)
      if (reshow || pendingReshowRef.current) setDismissed(false)
    } catch {
      // Offline, timed out, or a non-JSON answer (e.g. an SPA
      // fallback): stay quiet and try again next cycle.
    } finally {
      window.clearTimeout(timeout)
      pendingReshowRef.current = false
      checkingRef.current = false
    }
  }, [])

  // Mount + interval + tab-return triggers. Cleanup removes every
  // listener and the interval, so StrictMode double-mounting and
  // unmounts never leak duplicates.
  useEffect(() => {
    void check(false)
    const interval = window.setInterval(() => void check(true), CHECK_INTERVAL_MS)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void check(true)
    }
    const onFocus = () => void check(true)
    const onPageShow = (event: PageTransitionEvent) => {
      // bfcache restore: the restored page is by definition old.
      if (event.persisted) void check(true)
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', onFocus)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [check])

  // A dismissed banner comes back on the next route change (and on
  // the next check cycle, via reshow above).
  useEffect(() => {
    setDismissed(false)
  }, [location.pathname])

  if (!availableBuild || dismissed) return null

  const aboveBottomNav =
    location.pathname.startsWith('/driver') ||
    location.pathname.startsWith('/admin')

  return (
    <div
      className={aboveBottomNav ? 'update-banner update-banner-above-nav' : 'update-banner'}
      role="status"
      aria-live="polite"
    >
      {/* Ann's custom flat icon style (blue/teal, navy outline) —
          never Lucide. */}
      <svg
        className="update-banner-icon"
        viewBox="0 0 24 24"
        width="22"
        height="22"
        aria-hidden="true"
      >
        <path
          d="M20 12a8 8 0 1 1-2.34-5.66"
          fill="none"
          stroke="#ffffff"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
        <path d="M20.5 3.5v4h-4z" fill="#00cbb7" stroke="#ffffff" strokeWidth="1.6" strokeLinejoin="round" />
        <circle cx="12" cy="12" r="2.6" fill="#ffc220" stroke="#ffffff" strokeWidth="1.6" />
      </svg>
      <span className="update-banner-text">A new version is available</span>
      <button
        type="button"
        className="update-banner-refresh"
        onClick={() => window.location.reload()}
      >
        Refresh
      </button>
      <button
        type="button"
        className="update-banner-dismiss"
        aria-label="Dismiss update notice"
        onClick={() => setDismissed(true)}
      >
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
          <path
            d="M5 5l14 14M19 5L5 19"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.6"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>
  )
}
