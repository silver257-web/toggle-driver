// Route guard for the Super Admin Control Center (Stage 5).
// While the session or the admin roles are still loading, show a plain
// loading state; when signed out, send the visitor to /login. A signed-in
// user with NO active admin_roles row gets a plain "Admin access only"
// page — no redirect loop — with a link to the Driver Portal and a
// sign-out button. Admins (active admin_roles row) get the outlet.

import { Link, Navigate, Outlet, useNavigate } from 'react-router-dom'
import { useDriver } from '../state/driver'
import { useAdmin } from '../hooks/useAdmin'
import LoadingScreen from './LoadingScreen'

export default function RequireAdmin() {
  const { signedIn, authLoading, signOut } = useDriver()
  const { isAdmin, adminLoading } = useAdmin()
  const navigate = useNavigate()

  if (authLoading || adminLoading) {
    // Bare loading page (same as the driver guards): no admin
    // shell renders before the session and roles are known.
    return <LoadingScreen />
  }

  if (!signedIn) {
    return <Navigate to="/login" replace />
  }

  if (!isAdmin) {
    return (
      <div className="admin-shell">
        <div className="admin-body">
          <main className="admin-main">
            <h1>Admin access only</h1>
            <p>
              This account is not an administrator. The Super Admin Control
              Center is only for accounts with an active admin role. If you
              should have admin access, ask a Super Admin to grant you a
              role.
            </p>
            <div className="offer-actions">
              <Link className="btn btn-inline" to="/driver">
                Go to the Driver Portal
              </Link>
              <button
                type="button"
                className="btn btn-ghost btn-inline"
                onClick={() => {
                  void signOut().then(() => navigate('/login'))
                }}
              >
                Sign out
              </button>
            </div>
          </main>
        </div>
      </div>
    )
  }

  return <Outlet />
}
