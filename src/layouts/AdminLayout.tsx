// Super Admin Control Center shell (Stage 5).
//
// The sidebar nav lists every admin section; sections for Stages 6–11
// are placeholders until their stage lands. The topbar shows the
// signed-in admin's name/email and role label(s), with a working
// sign-out button.

import { useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import ToggleLogo from '../components/ToggleLogo'
import { NavIcon, type NavIconName } from '../components/NavIcons'
import { useDriver } from '../state/driver'
import { useAdmin } from '../hooks/useAdmin'
import { ROLE_DISPLAY_NAMES } from '../lib/adminData'

const NAV: { to: string; label: string; end?: boolean; icon: NavIconName }[] = [
  { to: '/admin', label: 'Dashboard', end: true, icon: 'dashboard' },
  { to: '/admin/drivers', label: 'Drivers', icon: 'drivers' },
  { to: '/admin/kyc', label: 'KYC', icon: 'kyc' },
  { to: '/admin/deliveries', label: 'Deliveries', icon: 'deliveries' },
  { to: '/admin/dispatch', label: 'Dispatch', icon: 'dispatch' },
  { to: '/admin/tracking', label: 'Tracking', icon: 'tracking' },
  { to: '/admin/earnings', label: 'Earnings', icon: 'earnings' },
  { to: '/admin/offers', label: 'Offers', icon: 'offers' },
  { to: '/admin/reports', label: 'Reports', icon: 'reports' },
  { to: '/admin/roles', label: 'Roles & Permissions', icon: 'roles' },
  { to: '/admin/audit-logs', label: 'Audit Logs', icon: 'audit' },
]

// Mobile bottom nav (2026-12-09 — Ann: on phones the admin menu
// must work like the driver portal's: a fixed bottom bar with
// icons, extras under "More"). The five primary sections fit the
// bar; everything else lives in the More sheet. Desktop keeps the
// full sidebar exactly as it is — this nav is display:none above
// 600px (see admin-mobile-nav.css).
const MOBILE_NAV: { to: string; label: string; end?: boolean; icon: NavIconName }[] = [
  { to: '/admin', label: 'Dashboard', end: true, icon: 'dashboard' },
  { to: '/admin/drivers', label: 'Drivers', icon: 'drivers' },
  { to: '/admin/kyc', label: 'KYC', icon: 'kyc' },
  { to: '/admin/deliveries', label: 'Deliveries', icon: 'deliveries' },
  { to: '/admin/earnings', label: 'Earnings', icon: 'earnings' },
]

const MORE_NAV: { to: string; label: string; icon: NavIconName }[] = [
  { to: '/admin/dispatch', label: 'Dispatch', icon: 'dispatch' },
  { to: '/admin/tracking', label: 'Tracking', icon: 'tracking' },
  { to: '/admin/offers', label: 'Offers', icon: 'offers' },
  { to: '/admin/reports', label: 'Reports', icon: 'reports' },
  { to: '/admin/roles', label: 'Roles & Permissions', icon: 'roles' },
  { to: '/admin/audit-logs', label: 'Audit Logs', icon: 'audit' },
  { to: '/admin/notifications', label: 'Notifications', icon: 'notifications' },
  { to: '/admin/support', label: 'Support', icon: 'ticket' },
]

/** The "More" sheet for phones — same behaviour as the driver
 *  portal's More sheet (bottom sheet, closes on navigation), but
 *  in the admin's own look: navy header band with the admin's
 *  initial + name + role, rows with the sidebar's icon + label.
 *  Sign out lives here on phones: the topbar button is hidden
 *  below 600px so the header fits (see admin-mobile-nav.css). */
export function AdminMoreSheet({
  onClose,
  adminName,
  roleLabel,
  onSignOut,
}: {
  onClose: () => void
  adminName?: string
  roleLabel?: string
  onSignOut: () => void
}) {
  const firstName = (adminName || 'Admin').split(' ')[0] || 'Admin'
  const initial = (firstName[0] || 'A').toUpperCase()
  return (
    <div className="admin-more-sheet" role="dialog" aria-label="More pages">
      <div className="admin-more-sheet-card">
        <div className="admin-more-head">
          <span className="admin-more-avatar" aria-hidden="true">
            {initial}
          </span>
          <span className="admin-more-id">
            <span className="admin-more-name">{firstName}</span>
            <span className="admin-more-role">{roleLabel || 'Admin'}</span>
          </span>
        </div>
        {MORE_NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            className={({ isActive }) =>
              `admin-more-link${isActive ? ' active' : ''}`
            }
            onClick={onClose}
          >
            <span className="admin-more-icon" aria-hidden="true">
              <NavIcon name={item.icon} />
            </span>
            {item.label}
          </NavLink>
        ))}
        <button
          type="button"
          className="admin-more-signout"
          onClick={onSignOut}
        >
          Sign out
        </button>
        <button
          type="button"
          className="link admin-more-close"
          onClick={onClose}
        >
          Close
        </button>
      </div>
    </div>
  )
}

export default function AdminLayout() {
  const { driver, signOut } = useDriver()
  const { roles } = useAdmin()
  const navigate = useNavigate()
  const location = useLocation()
  const [moreOpen, setMoreOpen] = useState(false)

  // "More" reads as active when the admin is on one of its pages.
  const moreActive = MORE_NAV.some((item) =>
    location.pathname.startsWith(item.to),
  )

  const handleSignOut = () => {
    void signOut().then(() => navigate('/login'))
  }

  const roleLabels = roles
    .map(
      (role) =>
        ROLE_DISPLAY_NAMES[role as keyof typeof ROLE_DISPLAY_NAMES] ?? role,
    )
    .join(', ')

  // Stage 12 fix (item 27): the header names the signed-in role —
  // "Super Admin Control Center" only for a Super Admin, otherwise
  // "<Role> — Admin Control Center", or the neutral title when no
  // role label is loaded yet.
  const headerTitle = roles.includes('super_admin')
    ? 'Super Admin Control Center'
    : roleLabels
      ? `${roleLabels} — Admin Control Center`
      : 'Admin Control Center'

  return (
    <div className="admin-shell">
      <aside className="admin-sidebar">
        <div className="admin-brand">
          <ToggleLogo variant="white" height={32} to="/admin" />
          <div>
            <span>Admin Control Center</span>
          </div>
        </div>
        <nav className="admin-nav" aria-label="Admin">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `admin-nav-link${isActive ? ' active' : ''}`
              }
            >
              <span className="admin-nav-icon">
                <NavIcon name={item.icon} />
              </span>
              <span className="admin-nav-label">{item.label}</span>
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="admin-body">
        <header className="admin-topbar">
          <ToggleLogo variant="white" height={28} to="/admin" />
          <strong>{headerTitle}</strong>
          <span className="admin-topbar-user">
            {driver.name || driver.email || 'Signed in'}
            {roleLabels ? ` — ${roleLabels}` : ''}
          </span>
          <div className="admin-topbar-actions">
            <NavLink
              to="/admin/notifications"
              className={({ isActive }) =>
                `topbar-icon-btn${isActive ? ' active' : ''}`
              }
              aria-label="Notifications"
              title="Notifications"
            >
              <NavIcon name="notifications" size={20} />
            </NavLink>
            <NavLink
              to="/admin/support"
              className={({ isActive }) =>
                `topbar-icon-btn${isActive ? ' active' : ''}`
              }
              aria-label="Support"
              title="Support"
            >
              <NavIcon name="ticket" size={20} />
            </NavLink>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-inline"
            onClick={() => {
              void signOut().then(() => navigate('/login'))
            }}
          >
            Sign out
          </button>
        </header>
        <main className="admin-main">
          <Outlet />
        </main>
        {/* Mobile bottom nav — same behaviour as the driver
            portal's (fixed bar, icons, More sheet). Hidden on
            desktop by admin-mobile-nav.css. */}
        <nav className="admin-bottom-nav" aria-label="Admin">
          {MOBILE_NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => (isActive ? 'active' : '')}
            >
              <span className="admin-bottom-nav-icon" aria-hidden="true">
                <NavIcon name={item.icon} />
              </span>
              {item.label}
            </NavLink>
          ))}
          <button
            type="button"
            className={moreActive ? 'active' : ''}
            aria-expanded={moreOpen}
            aria-label="More"
            onClick={() => setMoreOpen((prev) => !prev)}
          >
            <span className="admin-bottom-nav-icon" aria-hidden="true">
              <NavIcon name="more" />
            </span>
            More
          </button>
        </nav>
        {moreOpen && (
          <AdminMoreSheet
            onClose={() => setMoreOpen(false)}
            adminName={driver.name || driver.email}
            roleLabel={roleLabels || undefined}
            onSignOut={handleSignOut}
          />
        )}
      </div>
    </div>
  )
}
