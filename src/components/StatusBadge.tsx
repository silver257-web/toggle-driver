// Status badge for driver / document / delivery statuses (Stage 6).
// Plain text + colour, no icons.

import type { DeliveryStatus, DriverStatus } from '../lib/database.types'
import { deliveryStatusLabel, driverStatusLabel } from '../lib/adminData'

const DRIVER_BADGE_CLASS: Record<DriverStatus, string> = {
  pending: 'pending',
  under_review: 'under_review',
  waitlisted: 'pending',
  approved: 'approved',
  rejected: 'rejected',
  suspended: 'suspended',
  deactivated: 'deactivated',
}

export function DriverStatusBadge({ status }: { status: DriverStatus }) {
  return (
    <span className={`status-badge ${DRIVER_BADGE_CLASS[status]}`}>
      {driverStatusLabel(status)}
    </span>
  )
}

/** Generic badge for any short status label (deliveries, documents). */
export function StatusBadge({
  label,
  tone,
}: {
  label: string
  tone?: 'approved' | 'rejected' | 'pending' | 'under_review' | 'neutral'
}) {
  return <span className={`status-badge ${tone ?? 'neutral'}`}>{label}</span>
}

const DELIVERY_BADGE_TONE: Record<
  DeliveryStatus,
  'pending' | 'under_review' | 'approved' | 'rejected'
> = {
  pending: 'pending',
  awaiting_assignment: 'pending',
  assigned: 'under_review',
  accepted: 'under_review',
  en_route_to_pickup: 'under_review',
  arrived_at_pickup: 'under_review',
  picked_up: 'under_review',
  in_transit: 'under_review',
  arrived_at_destination: 'under_review',
  delivered: 'approved',
  failed: 'rejected',
  cancelled: 'rejected',
}

export function DeliveryStatusBadge({ status }: { status: DeliveryStatus }) {
  return (
    <StatusBadge
      label={deliveryStatusLabel(status)}
      tone={DELIVERY_BADGE_TONE[status]}
    />
  )
}
