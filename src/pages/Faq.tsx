import { Link } from 'react-router-dom'

const FAQS = [
  {
    q: 'How much can I earn?',
    a: 'Typical hourly earnings are $18–$26, though earnings vary by zone, trip type, and time of day. Drivers keep 100% of customer tips, and incentives can add to a trip\u2019s pay.',
  },
  {
    q: 'How do I get paid?',
    a: 'Payouts are sent by direct deposit every week. You can see every trip, tip, and incentive itemised in Earnings in your Driver Portal.',
  },
  {
    q: 'What do I need to start?',
    a: 'You need to be 18 or older with a valid U.S. driver\u2019s license, a reliable vehicle with valid auto insurance, and a computer or phone with internet access. You also need to pass a background check before your first trip.',
  },
  {
    q: 'How do offers work?',
    a: 'When you tap TOGGLE NOW, offers appear in Trips with the pay shown up front — delivery, tip, and incentive. Accept the ones that fit your day and follow the trip stop by stop.',
  },
  {
    q: 'Where can I deliver?',
    a: 'We are available in all 50 states and can deliver nationwide. You pick your home zone when you sign up.',
  },
  {
    q: 'How long does signing up take?',
    a: 'The sign-up form takes about ten minutes. You can finish verification after signing up.',
  },
]

export default function Faq() {
  return (
    <div className="page-wrap prose-page">
      <h1>FAQ</h1>
      <p>Answers to the questions drivers ask us most.</p>
      <div className="faq-list">
        {FAQS.map((item) => (
          <details key={item.q} className="faq-item">
            <summary>{item.q}</summary>
            <p>{item.a}</p>
          </details>
        ))}
      </div>
      <p>
        Still stuck? Visit <Link to="/help">Help and Support</Link> or{' '}
        <Link to="/contact">Contact Us</Link>.
      </p>
    </div>
  )
}
