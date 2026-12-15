// "Popular offer times" chart (portal redesign, 2026-12-08) —
// hourly bars, 6a–9p, of how many of the driver's currently
// eligible offers are in their window during each hour today (see
// popularOfferTimes). Hours already past are grey, the current hour
// onwards is blue — the same split as the reference screenshot.
//
// When the driver has no offers to chart, the bars are a clearly
// marked static illustration of typical offer times, NOT live data:
// the caption says so in plain language, so an empty chart never
// pretends to be real.

import { Link } from 'react-router-dom'
import {
  CHART_HOUR_LABELS,
  popularOfferTimes,
} from '../lib/tripFormat'
import type { LiveOffer } from '../lib/driverData'

/** The screenshot's bar shape, as relative heights 6a–9p — used
 *  ONLY for the clearly-marked illustration when there is nothing
 *  real to chart. */
const ILLUSTRATION_BARS = [
  0.35, 0.3, 0.45, 0.4, 0.55, 0.5, 0.8, 0.95, 0.85, 0.9, 0.6, 0.5, 0.45,
  0.35, 0.25, 0.7,
]

export default function PopularTimesChart({
  offers,
}: {
  offers: LiveOffer[]
}) {
  const counts = popularOfferTimes(offers)
  const total = counts.reduce((s, n) => s + n, 0)
  const isIllustration = total === 0
  const max = isIllustration
    ? 1
    : Math.max(...counts, 1)
  const heights = isIllustration
    ? ILLUSTRATION_BARS
    : counts.map((n) => n / max)
  const nowHour = new Date().getHours()

  return (
    <section className="portal-chart" aria-label="Popular offer times">
      <Link to="/driver/offers" className="portal-chart-head">
        <span>
          <strong>Popular offer times: today</strong>
          <span className="portal-chart-sub">
            Explore additional days to drive this week.
          </span>
        </span>
        <span className="portal-chart-chevron" aria-hidden="true">
          ›
        </span>
      </Link>
      <div
        className="portal-chart-bars"
        role="img"
        aria-label={
          isIllustration
            ? 'Typical offer times, illustration — no offers to chart yet'
            : 'Offers available by hour today'
        }
      >
        {heights.map((h, i) => {
          const hour = 6 + i
          const isPast = hour < nowHour
          return (
            <div key={hour} className="portal-chart-bar-wrap">
              <div
                className={`portal-chart-bar${isPast ? ' past' : ''}`}
                style={{ height: `${Math.max(6, h * 100)}%` }}
              />
              {CHART_HOUR_LABELS.some((l) => l.hour === hour) && (
                <span className="portal-chart-label">
                  {CHART_HOUR_LABELS.find((l) => l.hour === hour)?.label}
                </span>
              )}
            </div>
          )
        })}
      </div>
      {isIllustration && (
        <p className="portal-chart-note">
          Typical offer times — illustration. No offers to chart yet.
        </p>
      )}
    </section>
  )
}
