import { Link } from 'react-router-dom'
import PillButton from '../components/PillButton'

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
    title: 'Get paid weekly',
    body: 'Direct deposit every week, with tips and incentives itemised in Earnings.',
  },
]

export default function HowItWorks() {
  return (
    <div className="page-wrap prose-page">
      <h1>How It Works</h1>
      <p>
        Driving on the Toggle Driver platform takes four steps — from signing
        up to your first weekly payout.
      </p>
      <ol className="steps-grid">
        {STEPS.map((step) => (
          <li key={step.n}>
            <span className="step-num">{step.n}</span>
            <strong>{step.title}</strong>
            <p>{step.body}</p>
          </li>
        ))}
      </ol>
      <p>
        Once you are online, offers appear in Trips with the pay shown up
        front. You follow each trip stop by stop — pickup at the store, then
        each drop-off — and the trip is tracked in your History and Earnings.
      </p>
      <Link to="/register">
        <PillButton>Sign up to drive</PillButton>
      </Link>
      <p className="fine-print">
        *Earnings vary by zone, trip type, and time of day. Drivers keep 100%
        of customer tips.
      </p>
    </div>
  )
}
