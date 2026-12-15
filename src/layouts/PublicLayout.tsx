import { Link, Outlet } from 'react-router-dom'
import ToggleLogo from '../components/ToggleLogo'

export default function PublicLayout() {
  return (
    <div className="public-shell">
      <header className="public-nav">
        <div className="public-nav-inner">
          <Link to="/" className="public-brand">
            <ToggleLogo variant="dark" height={36} />
          </Link>
          <nav className="public-links" aria-label="Main">
            <Link to="/how-it-works">How it works</Link>
            <Link to="/requirements">Requirements</Link>
          </nav>
          <div className="public-actions">
            <Link to="/login" className="btn btn-outline-navy public-login">
              Sign in
            </Link>
            <Link to="/register" className="btn public-cta">
              Become a Driver
            </Link>
          </div>
        </div>
      </header>

      <main>
        <Outlet />
      </main>

      <footer className="public-footer">
        <div className="public-footer-inner">
          <div className="public-footer-brand">
            <ToggleLogo variant="white" height={32} />
          </div>
          <nav className="public-footer-links" aria-label="Footer">
            <Link to="/about">About Us</Link>
            <Link to="/how-it-works">How It Works</Link>
            <Link to="/become-a-driver">Become a Driver</Link>
            <Link to="/requirements">Driver Requirements</Link>
            <Link to="/faq">FAQ</Link>
            <Link to="/contact">Contact Us</Link>
            <Link to="/help">Help and Support</Link>
            <Link to="/terms">Terms and Conditions</Link>
            <Link to="/privacy">Privacy Policy</Link>
          </nav>
          <p>© 2026 Toggle Driver, Inc. · Deliver on your schedule, get paid every week.</p>
        </div>
      </footer>
    </div>
  )
}
