import { Link } from 'react-router-dom'

const TOPICS = [
  {
    title: 'Getting started',
    body: 'Signing up, verification, picking your zone, and your first trip.',
  },
  {
    title: 'Offers and trips',
    body: 'How offers appear, what the pay breakdown means, and following a trip stop by stop.',
  },
  {
    title: 'Earnings and payouts',
    body: 'Weekly direct deposit, tips, incentives, and reading your Earnings page.',
  },
  {
    title: 'Account and documents',
    body: 'Updating your details, vehicle, and documents in your Driver Portal.',
  },
]

export default function Help() {
  return (
    <div className="page-wrap prose-page">
      <h1>Help and Support</h1>
      <p>
        Find answers below, or <Link to="/contact">contact us</Link> and our
        support team will help.
      </p>
      <div className="help-grid">
        {TOPICS.map((topic) => (
          <article key={topic.title} className="card">
            <h3>{topic.title}</h3>
            <p>{topic.body}</p>
          </article>
        ))}
      </div>
      <p>
        Forgot your password? Use the &ldquo;Forgot password?&rdquo; link on
        the <Link to="/login">login page</Link> to reset it.
      </p>
    </div>
  )
}
