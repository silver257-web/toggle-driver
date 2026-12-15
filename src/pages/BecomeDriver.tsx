import { Link } from 'react-router-dom'
import PillButton from '../components/PillButton'

export default function BecomeDriver() {
  return (
    <div className="page-wrap prose-page">
      <h1>Become a Driver</h1>
      <p>
        Deliver shopping and grocery orders from stores near you. Go online,
        accept offers, get paid per trip — on your own schedule.
      </p>
      <ul className="checklist">
        <li>$18–$26 typical hourly*</li>
        <li>100% of tips are yours</li>
        <li>Weekly direct deposit</li>
        <li>Choose the offers you accept and when you want to drive</li>
        <li>Available in all 50 states</li>
      </ul>
      <p>
        Signing up takes about ten minutes. You can finish verification after
        signing up, then pick your zone and tap TOGGLE NOW when you are ready
        to drive.
      </p>
      <div className="cta-row">
        <Link to="/register">
          <PillButton>Sign up to drive</PillButton>
        </Link>
        <Link to="/requirements">
          <PillButton variant="ghost">Check the requirements</PillButton>
        </Link>
      </div>
      <p className="fine-print">
        *Earnings vary by zone, trip type, and time of day. Drivers keep 100%
        of customer tips.
      </p>
    </div>
  )
}
