// Route guard for the Driver Portal (Stage 3). While the session is
// still loading, show a plain loading state; when signed out, send the
// visitor to /login. Admin routes are not touched by this guard.

import { Navigate, Outlet } from 'react-router-dom'
import { useDriver } from '../state/driver'
import LoadingScreen from './LoadingScreen'

export default function RequireAuth() {
  const { signedIn, authLoading } = useDriver()

  if (authLoading) {
    // Bare loading page — no portal shell (same as the access
    // gate's loading state): nothing of the Driver Portal may
    // render before the session is known.
    return <LoadingScreen />
  }

  if (!signedIn) {
    return <Navigate to="/login" replace />
  }

  return <Outlet />
}
