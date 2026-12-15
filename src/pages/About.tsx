import { Link } from 'react-router-dom'
import PillButton from '../components/PillButton'

export default function About() {
  return (
    <div className="page-wrap prose-page">
      <h1>About Us</h1>
      <p>
        Toggle Driver is a driver and delivery management platform for the
        United States. We connect independent drivers with stores and
        customers who need shopping and grocery orders delivered — in all 50
        states.
      </p>
      <p>
        Drivers run their own business on the platform: they choose when to
        go online, which offers to accept, and where they want to deliver.
        Every offer shows the pay up front, drivers keep 100% of customer
        tips, and payouts arrive by direct deposit every week.
      </p>
      <p>
        The platform is run through one website — a public site for
        prospective drivers, a Driver Portal for day-to-day driving, and an
        Admin Control Center where our operations team manages drivers,
        deliveries, and payouts.
      </p>
      <Link to="/become-a-driver">
        <PillButton>Become a Driver</PillButton>
      </Link>
    </div>
  )
}
