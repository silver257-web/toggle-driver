import type { EarningsPoint } from '../types'
import { money } from '../lib/format'

interface EarningsChartProps {
  data: EarningsPoint[]
}

export default function EarningsChart({ data }: EarningsChartProps) {
  if (data.length === 0) {
    return <p className="empty">No earnings in this period yet.</p>
  }
  const max = Math.max(0, ...data.map((d) => d.amount))
  return (
    <div className="chart">
      {data.map((d) => (
        <div className="bar-col" key={d.day}>
          <span className="bar-val">{money(d.amount)}</span>
          <div
            className="bar"
            style={{ height: `${max === 0 ? 8 : Math.max(8, (d.amount / max) * 120)}px` }}
          />
          <span className="bar-label">{d.day}</span>
        </div>
      ))}
    </div>
  )
}
