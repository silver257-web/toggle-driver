import { useState } from 'react'
import {
  NavLink,
  Outlet,
  useLocation,
  useNavigate,
  useOutletContext,
} from 'react-router-dom'
import ToggleLogo from '../components/ToggleLogo'
import { NavIcon, type NavIconName } from '../components/NavIcons'
import type { DriverAccessContext } from '../components/RequireDriverAccess'
import { useDriver } from '../state/driver'

// Desktop sidebar nav (2026-12-09 — Ann: the desktop menu must
// be the SAME six items as the mobile bottom nav, icons included):
// Home, Trips, Earnings, Notifications, Profile, More. The pages
// that used to be listed here (Assignments, History, Your Zone,
// Incentive Programs, Invite & Earn, Support) live under "More",
// which expands inline in the sidebar. Notifications also stays
// in the topbar bell, as on mobile — the two open the same view.
const DESKTOP_NAV: { to: string; label: string; end?: boolean; icon: NavIconName }[] = [
  { to: '/driver', label: 'Home', end: true, icon: 'home' },
  { to: '/driver/offers', label: 'Trips', icon: 'car' },
  { to: '/driver/earnings', label: 'Earnings', icon: 'dollar' },
  { to: '/driver/notifications', label: 'Notifications', icon: 'notifications' },
  { to: '/driver/profile', label: 'Profile', icon: 'profile' },
]

// Phone bottom nav (portal redesign, 2026-12-08) — the five tabs
// from the reference screenshots, plus Profile as its own tab
// (Ann, 2026-12-08). Notifications lives HERE on mobile and stays
// in the topbar bell on desktop — the two open the same view.
// "More" is not a route: it opens a sheet with the pages that do
// not have their own tab (Assignments, History, Support).
const MOBILE_NAV: { to: string; label: string; end?: boolean; icon: NavIconName }[] = [
  { to: '/driver', label: 'Home', end: true, icon: 'home' },
  { to: '/driver/offers', label: 'Trips', icon: 'car' },
  { to: '/driver/earnings', label: 'Earnings', icon: 'dollar' },
  { to: '/driver/notifications', label: 'Notifications', icon: 'notifications' },
  { to: '/driver/profile', label: 'Profile', icon: 'profile' },
]

const MORE_NAV: { to: string; label: string }[] = [
  { to: '/driver/assignments', label: 'Assignments' },
  { to: '/driver/history', label: 'History' },
  { to: '/driver/zone', label: 'Your Zone' },
  { to: '/driver/incentives', label: 'Incentive Programs' },
  { to: '/driver/invite', label: 'Invite & Earn' },
  { to: '/driver/support', label: 'Support' },
]

/** The "More" sheet, extracted so the preview harness can render
 *  it directly (DashboardLayout itself needs a live session).
 *  Restyled 2026-12-09 from the real app's More menu
 *  (files/toggle-app-reference/23-more-menu.jpg): blue header band
 *  with the circular avatar + first name, then plain blue-text
 *  rows with no icons. Only our real pages are listed — the
 *  reference's My Metrics / Resource Center / Certifications /
 *  default-navigation rows have no such pages here and are not
 *  invented. The warning popup covering the bottom of the
 *  reference is not part of the app design and is not reproduced. */
export function MoreSheet({
  onClose,
  driverName,
  profilePictureUrl,
}: {
  onClose: () => void
  driverName?: string
  /** Signed URL for the driver's profile picture (migration 0025),
   *  or null — the avatar then shows the first initial. */
  profilePictureUrl?: string | null
}) {
  const firstName = (driverName || 'Driver').split(' ')[0] || 'Driver'
  const initial = (firstName[0] || 'D').toUpperCase()
  return (
    <div
      className="portal-more-sheet"
      role="dialog"
      aria-label="More pages"
    >
      <div className="portal-more-sheet-card">
        <div className="portal-more-head">
          <span className="portal-more-avatar" aria-hidden="true">
            {profilePictureUrl ? (
              <img src={profilePictureUrl} alt="" />
            ) : (
              initial
            )}
          </span>
          <span className="portal-more-name">{firstName}</span>
        </div>
        {MORE_NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            className="portal-more-link"
            onClick={onClose}
          >
            {item.label}
          </NavLink>
        ))}
        <button
          type="button"
          className="link portal-more-close"
          onClick={onClose}
        >
          Close
        </button>
      </div>
    </div>
  )
}

export default function DashboardLayout() {
  const { driver, toast, unreadCount, signOut, online } = useDriver()
  // The access gate already loaded the summary to decide this
  // driver may be here; reuse it (and forward it to the page)
  // instead of loading a second copy that arrives late and
  // flashes the wrong screen on sign-in.
  const accessContext = useOutletContext<DriverAccessContext>()
  const navigate = useNavigate()
  const location = useLocation()
  const [moreOpen, setMoreOpen] = useState(false)

  // "More" reads as active when the driver is on one of its pages.
  const moreActive = MORE_NAV.some((item) =>
    location.pathname.startsWith(item.to),
  )
  // Desktop: More expands inline in the sidebar (its pages are
  // always visible when the driver is on one of them).
  const [moreExpanded, setMoreExpanded] = useState(false)
  const showMoreItems = moreExpanded || moreActive

  // The nav follows the KYC-first access gate — and it fails CLOSED.
  // Before an admin approves a driver, the driver sees NO navigation
  // tabs at all: just the application status on Home (2026-12-05).
  // That covers under review, rejected, needs-info, suspended,
  // deactivated, and KYC-not-submitted — and also the moments before
  // the application summary has loaded (access null, the gate's
  // fail-open error path). The old code fell back to the FULL nav
  // in that case, so the whole tab list flashed for every
  // unapproved driver while the status was still loading. Only an accepted driver sees the full nav. The
  // topbar (logo, bell, ticket, log out) stays as-is, and the gate
  // still decides what is reachable — this is only about what is
  // visible.
  const access = accessContext?.access ?? null
  const nav = access === 'accepted' ? DESKTOP_NAV : []
  const mobileNav = access === 'accepted' ? MOBILE_NAV : []

  const logOut = () => {
    void signOut()
    navigate('/login')
  }

  // Desktop sidebar header, matching the app's More menu
  // (files/toggle-app-reference/23-more-menu.jpg): circular avatar
  // with the driver's first initial (no photo exists) + first name
  // on the blue band. The Toggle logo lives in the topbar instead.
  const firstName = (driver.name || 'Driver').split(' ')[0] || 'Driver'
  const initial = (firstName[0] || 'D').toUpperCase()

  return (
    <div className="dash-shell">
      <aside className="dash-sidebar">
        <div className="dash-profile-band">
          <span className="dash-profile-avatar" aria-hidden="true">
            {driver.profilePictureUrl ? (
              <img src={driver.profilePictureUrl} alt="" />
            ) : (
              initial
            )}
          </span>
          <span className="dash-profile-name">{firstName}</span>
        </div>
        <nav className="dash-nav" aria-label="Driver portal">
          {nav.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `dash-nav-link${isActive ? ' active' : ''}`
              }
            >
              <span className="dash-nav-icon" aria-hidden="true">
                <NavIcon name={item.icon} />
                {item.to === '/driver/notifications' &&
                  unreadCount > 0 && (
                    <span className="dash-nav-badge">{unreadCount}</span>
                  )}
              </span>
              {item.label}
            </NavLink>
          ))}
          {nav.length > 0 && (
            <>
              <button
                type="button"
                className={`dash-nav-link${moreActive ? ' active' : ''}`}
                aria-expanded={showMoreItems}
                onClick={() => setMoreExpanded((prev) => !prev)}
              >
                <span className="dash-nav-icon" aria-hidden="true">
                  <NavIcon name="more" />
                </span>
                More
                <span
                  className="dash-nav-more-chevron"
                  aria-hidden="true"
                >
                  ›
                </span>
              </button>
              {showMoreItems &&
                MORE_NAV.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    className={({ isActive }) =>
                      `dash-nav-link dash-nav-sub${isActive ? ' active' : ''}`
                    }
                  >
                    {item.label}
                  </NavLink>
                ))}
            </>
          )}
        </nav>
        <div className="dash-sidebar-foot">
          <p className="dash-zone">{driver.zone} zone</p>
          <button className="link" onClick={logOut}>
            Log out
          </button>
        </div>
      </aside>

      <div className="dash-body">
        <header className="dash-topbar">
          <ToggleLogo variant="white" height={28} to="/driver" />
          <span className="app-bar-zone">
            {driver.zone || 'Riverside'} • {online ? 'Online' : 'Offline'}
          </span>
          <div className="dash-topbar-actions">
            <NavLink
              to="/driver/notifications"
              className={({ isActive }) =>
                `topbar-icon-btn${isActive ? ' active' : ''}`
              }
              aria-label="Notifications"
              title="Notifications"
            >
              <NavIcon name="notifications" size={20} />
              {unreadCount > 0 && (
                <span className="topbar-badge">{unreadCount}</span>
              )}
            </NavLink>
            <NavLink
              to="/driver/support"
              className={({ isActive }) =>
                `topbar-icon-btn${isActive ? ' active' : ''}`
              }
              aria-label="Support"
              title="Support"
            >
              <NavIcon name="ticket" size={20} />
            </NavLink>
            <button className="link dash-logout" onClick={logOut}>
              Log out
            </button>
          </div>
        </header>
        <main className="dash-main">
          <Outlet context={accessContext} />
        </main>
        {/* The bottom nav is only rendered for accepted drivers —
            unapproved drivers get no tabs at all (see the nav rule
            above), so there is no empty fixed bar taking up space. */}
        {mobileNav.length > 0 && (
          <nav className="dash-bottom-nav" aria-label="Driver portal">
            {mobileNav.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) => (isActive ? 'active' : '')}
              >
                <span className="dash-bottom-nav-icon">
                  <NavIcon name={item.icon} />
                  {item.to === '/driver/notifications' && unreadCount > 0 && (
                    <span
                      className="dash-bottom-nav-dot"
                      aria-label={`${unreadCount} unread notifications`}
                    />
                  )}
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
              <span className="dash-bottom-nav-icon">
                <NavIcon name="more" />
              </span>
              More
            </button>
          </nav>
        )}
        {moreOpen && mobileNav.length > 0 && (
          <MoreSheet
            onClose={() => setMoreOpen(false)}
            driverName={driver.name}
            profilePictureUrl={driver.profilePictureUrl}
          />
        )}
      </div>

      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
