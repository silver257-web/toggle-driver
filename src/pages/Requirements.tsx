import { Link } from 'react-router-dom'
import PillButton from '../components/PillButton'
import requirementsArt from '../assets/illustration-requirements.png'

const REQUIREMENTS = [
  '18 or older with a valid U.S. driver\u2019s license',
  'A reliable vehicle with valid auto insurance',
  'A computer or phone with internet access to use the website',
  'Able to lift up to 40 lb',
  'Pass a background check; SSN required for payment',
]

export default function Requirements() {
  return (
    <div>
      {/* Edge-to-edge banner (2026-12-04): Ann's illustration of a
          driver photographing a delivered package at a doorstep,
          above the text, spanning the viewport — the image is square,
          so it is cropped with object-fit: cover to a banner height
          instead of pushing the text a full screen down. */}
      <div className="requirements-hero">
        <img
          src={requirementsArt}
          alt="Driver photographing a delivered package at a customer's doorstep"
        />
      </div>
      <div className="page-wrap prose-page">
      <h1>Driver Requirements</h1>
      <p>Here is what you need to drive on the Toggle Driver platform:</p>
      <ul className="checklist">
        {REQUIREMENTS.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <p>
        The background check is required before your first trip. Your Social
        Security number is used for payment and tax purposes only.
      </p>
      <Link to="/register">
        <PillButton>Sign up to drive</PillButton>
      </Link>
      <p className="fine-print">
        *Earnings vary by zone, trip type, and time of day. Drivers keep 100%
        of customer tips.
      </p>
      </div>
    </div>
  )
}
