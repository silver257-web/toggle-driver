// Route guard for the Driver Portal — KYC first (2026-12-04).
//
// A driver reaches the working portal only after an admin accepts
// them (KYC approved + driver approved). Until then:
//
// - 'needsKyc' (application unfinished, or the KYC review came
//   back rejected / needs more information): every driver route
//   sends them to the KYC application form. If they abandon the
//   form midway, the next sign-in lands them back on it — each
//   step saves as it is completed, so they resume where they
//   left off.
// - 'underReview' (everything submitted, waiting on the admin):
//   Home only, where the application status message (with the
//   admin's custom message) lives. The KYC form and the working
//   pages send them back to Home.
// - 'waitlisted' (KYC approved, on the waitlist — migration
//   0022): Home only, where the waitlist page lives. The KYC form
//   and the working pages send them back to Home, exactly like
//   underReview. Only a Super Admin approving them from the
//   waitlist opens the portal.
// - 'accepted': the whole portal.
//
// Sign-in flash fix (2026-12-05): this gate sits OUTSIDE the
// driver layout in App.tsx, and while the summary is still
// loading it renders a bare centred loading page — the turning
// toggle mark, no sidebar, no topbar, no portal shell of any kind. Before this fix the gate
// rendered inside the layout, so a driver whose account predates
// the KYC flow (no KYC record) saw the full portal shell flash
// for a split second on every sign-in, then vanish when the gate
// bounced them to the KYC form. The decision is now made before
// any portal chrome mounts.
//
// The gate also used to fail open while the summary had not loaded
// yet (useApplicationStatus starts with loading=false and
// summary=null, so "no summary" looked like "no application").
// Now "no summary and no error" means "still waiting" and holds
// the loading state; the gate only steps aside once a load was
// actually attempted and failed (error set) — then the pages show
// their own errors instead of trapping the driver on a loading
// screen. Admin routes are not touched by this guard.

import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { useApplicationStatus } from '../hooks/useApplicationStatus'
import {
  driverAccess,
  type ApplicationSummary,
  type DriverAccess,
} from '../lib/driverProfile'
import LoadingScreen from './LoadingScreen'

/**
 * The summary + access decision this gate already loaded, handed
 * to the layout and pages through the Outlet context. They used
 * to load their own copies, which arrived after the gate opened
 * — so on sign-in Home rendered the dashboard (or its loading
 * shell) briefly, then swapped to "We're reviewing your
 * information" once its own summary landed (Ann, 2026-12-11).
 * One load, shared: the first paint after the gate is the
 * driver's actual destination.
 */
export interface DriverAccessContext {
  summary: ApplicationSummary | null
  access: DriverAccess | null
}

export default function RequireDriverAccess() {
  const { summary, error } = useApplicationStatus()
  const location = useLocation()
  const path = location.pathname

  if (!summary) {
    // Still waiting for the application summary (initial state or
    // a load in flight): hold a bare loading state. The portal
    // shell must not render before the destination is known.
    // Fail open only when a load was attempted and failed — the
    // pages then show their own errors.
    if (error) {
      const context: DriverAccessContext = { summary: null, access: null }
      return <Outlet context={context} />
    }
    return <LoadingScreen />
  }

  const access = driverAccess(summary)

  if (access === 'needsKyc' && path !== '/driver/kyc') {
    return <Navigate to="/driver/kyc" replace />
  }

  if (access === 'underReview') {
    if (path !== '/driver') {
      return <Navigate to="/driver" replace />
    }
  }

  if (access === 'waitlisted') {
    if (path !== '/driver') {
      return <Navigate to="/driver" replace />
    }
  }

  const context: DriverAccessContext = { summary, access }
  return <Outlet context={context} />
}
