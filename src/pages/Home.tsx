import { Link } from 'react-router-dom'
import PillButton from '../components/PillButton'
import heroArt from '../assets/illustration-hero.png'
import dashboardArt from '../assets/illustration-dashboard.png'
import carIcon from '../assets/icon-car.svg'
import shoppingIcon from '../assets/icon-shopping-delivery.svg'
import routeIcon from '../assets/icon-delivery-route.svg'

import CountUp from '../components/CountUp'

// NOTE: the three figures in the "Toggle Driver by the numbers" band below
// are realistic stand-ins, NOT Ann's real numbers. Swap them for her real
// figures before pitching. They count up from 0 when the band scrolls into
// view, then tick +1 at random intervals (see CountUp.tsx).
const COUNTERS = [
  { value: 128500, label: 'Active drivers' },
  { value: 46800000, label: 'Deliveries completed' },
  { value: 892450000, label: 'Paid out to drivers', money: true },
]

const STEPS = [
  {
    n: 1,
    title: 'Sign up',
    body: 'Email, phone, and driver\u2019s license details — about ten minutes.',
  },
  {
    n: 2,
    title: 'Verify & pick your zone',
    body: 'Identity, insurance, and background check, then choose where you want to deliver.',
  },
  {
    n: 3,
    title: 'Tap TOGGLE NOW',
    body: 'Offers appear in Trips with the pay up front. Accept the ones that fit your day.',
  },
  {
    n: 4,
    title: 'Get paid on Stellar',
    body: 'Direct deposit every week, with tips and incentives itemised in Earnings.',
  },
]

// Why drive — the three cards with Ann's custom SVG icons, word for
// word from the Why Drive page (removed 2026-12-04 — Ann: put the
// three rectangles on the homepage instead, in the pale section, in
// place of the "Open your driver dashboard" block).
const WHY_DRIVE_ITEMS = [
  {
    icon: carIcon,
    alt: 'Car illustration',
    title: 'Why drive on the Toggle Driver platform?',
    body: 'The Toggle Driver website is an excellent way to run your own business, compared to traditional delivery driver jobs.',
  },
  {
    icon: shoppingIcon,
    alt: 'Shopping cart with delivery bag illustration',
    title: 'How do you use the Toggle Driver website?',
    body: 'Shopping, delivering, and earning is easy with the Toggle Driver website. You can choose the offers you accept and when you want to drive.',
  },
  {
    icon: routeIcon,
    alt: 'Map pin with delivery route illustration',
    title: 'Where does the Toggle Driver website deliver?',
    body: 'We are available in all 50 states and can deliver nationwide.',
  },
]

export default function Home() {
  return (
    <div>
      {/* Hero — text on the left, Ann's illustration on the right
          (2026-12-04: driver loading a box into a car trunk; the
          background was removed so it sits on the pale background
          with no box or panel behind it). Stacks on mobile. No human
          photographs. */}
      <section className="hero">
        <div className="hero-inner">
          <div className="hero-copy">
            <h1>
              Deliver shopping and grocery orders from stores near you. Go
              online, accept offers, get paid per trip in XLM or USDC on Stellar — on your own schedule.
            </h1>
            <div className="hero-stats">
              <div>
                <strong>$18–$26</strong>
                <span>typical hourly*</span>
              </div>
              <div>
                <strong>100%</strong>
                <span>of tips are yours</span>
              </div>
              <div>
                <strong>Weekly</strong>
                <span>direct deposit</span>
              </div>
            </div>
            <div className="hero-actions">
              <Link to="/register">
                <PillButton variant="navy">Sign Up</PillButton>
              </Link>
              <Link to="/login">
                <PillButton variant="outline-navy">Sign in</PillButton>
              </Link>
            </div>
          </div>
          <img
            className="hero-art"
            src={heroArt}
            alt="Driver loading a delivery box into the trunk of a car"
          />
        </div>
      </section>

      {/* Counters — count up from 0 when scrolled into view, then
          tick +1 at random intervals to feel live (see CountUp.tsx).
          Values are stand-ins, not Ann's real figures. */}
      <section className="counters-band">
        <div className="page-wrap">
          <h2>Toggle Driver by the numbers</h2>
          <p>
            A growing network of independent drivers delivering for stores and
            customers in all 50 states.
          </p>
          <div className="counters">
            {COUNTERS.map((c) => (
              <div key={c.label} className="counter">
                <strong>
                  <CountUp value={c.value} money={c.money} />
                </strong>
                <span>{c.label}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Driver dashboard + Why drive — ONE pale section (2026-12-04:
          the desktop preview and the "Open your driver dashboard" band
          merged so the section reads taller; 2026-12-04 Ann: remove
          the open-dashboard block and put the three Why Drive cards
          below the preview instead, in the same pale section — one
          section's padding, no seam). */}
      <section className="pale-section">
        <div className="page-wrap">
          <div className="desktop-preview">
            <div>
              <h2 className="section-heading">
                Your driver dashboard, on desktop
              </h2>
              <p className="section-sub">
                Your whole driving business, managed from one dashboard — the
                zone map with TOGGLE NOW, live offers with the pay shown up
                front, and every trip and payout tracked in Earnings. Sign in
                from any computer and pick up right where you left off.
              </p>
              <Link to="/login">
                <PillButton>Open your driver dashboard</PillButton>
              </Link>
            </div>
            <img
              className="desktop-preview-art"
              src={dashboardArt}
              alt="Driver working on a laptop — your whole driving business, managed from one dashboard"
            />
          </div>
          <div className="why-drive-block">
            <h2 className="section-heading">
              Driving on the Toggle Driver platform
            </h2>
            <div className="scroll-items">
              {WHY_DRIVE_ITEMS.map((item) => (
                <article key={item.title} className="scroll-item">
                  <img src={item.icon} alt={item.alt} />
                  <h3>{item.title}</h3>
                  <p>{item.body}</p>
                </article>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* How it works + Ready when you are — ONE blue section
          (2026-12-04: merged so it reads taller; the steps keep their
          white cards on the normal blue, then the ready block below,
          centred like the old blue band). */}
      <section className="blue-section">
        <div className="page-wrap">
          <h2 className="section-heading">How it works</h2>
          <ol className="steps-grid">
            {STEPS.map((step) => (
              <li key={step.n}>
                <span className="step-num">{step.n}</span>
                <strong>{step.title}</strong>
                <p>{step.body}</p>
              </li>
            ))}
          </ol>
          <div className="ready-block">
            <h2>Ready when you are</h2>
            <p>
              18 or older with a valid U.S. driver&apos;s license, a reliable
              vehicle with insurance, and a computer or phone with internet
              access — that&apos;s the core of it.
            </p>
            <div className="cta-row">
              <Link to="/requirements">
                <PillButton variant="ghost">See all requirements</PillButton>
              </Link>
              <Link to="/register">
                <PillButton>Sign up to drive</PillButton>
              </Link>
            </div>
            <p className="fine-print">
              *Earnings vary by zone, trip type, and time of day. Drivers
              keep 100% of customer tips.
            </p>
          </div>
        </div>
      </section>
    </div>
  )
}
