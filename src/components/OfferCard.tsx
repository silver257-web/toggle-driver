// Live offer card (Stage 4). An offer is a driver_offers row the
// driver is eligible for, with the driver's own offer_responses row
// when they have answered it. Accept/decline writes the response;
// the incentive is the offer's incentive_amount.

import type { LiveOffer } from '../lib/driverData'
import { formatDateTime, money } from '../lib/format'
import PillButton from './PillButton'
import carIcon from '../assets/icon-car.svg'

interface OfferCardProps {
  liveOffer: LiveOffer
  onAccept: (offerId: string) => void
  onDecline: (offerId: string) => void
  busy?: boolean
}

export default function OfferCard({
  liveOffer,
  onAccept,
  onDecline,
  busy,
}: OfferCardProps) {
  const { offer, response, eligibilityReason } = liveOffer
  return (
    <article className="card offer">
      <div className="offer-top">
        <span className="offer-type">
          <img className="offer-type-icon" src={carIcon} alt="" />
          Offer
        </span>
        <span className="offer-estimate">
          Incentive <strong>{money(offer.incentive_amount)}</strong>
        </span>
      </div>
      <h3>{offer.title}</h3>
      {offer.description && <p className="offer-store">{offer.description}</p>}
      <p className="offer-meta">
        {offer.ends_at
          ? `Ends ${formatDateTime(offer.ends_at)}`
          : 'No expiry date'}
        {eligibilityReason ? ` • ${eligibilityReason}` : ''}
      </p>
      {response ? (
        <p className="offer-meta">
          {/* Stage 12 fix (item 33): every response status gets its
              own wording — pending and expired answers used to read
              as "declined". */}
          {response.status === 'accepted'
            ? 'You accepted this offer'
            : response.status === 'declined'
              ? 'You declined this offer'
              : response.status === 'pending'
                ? 'Your response to this offer is still pending'
                : 'Your response to this offer expired'}
          {response.responded_at
            ? ` on ${formatDateTime(response.responded_at)}`
            : ''}
          .
        </p>
      ) : (
        <div className="offer-actions">
          <PillButton
            variant="ghost"
            disabled={busy}
            onClick={() => onDecline(offer.id)}
          >
            Decline
          </PillButton>
          <PillButton disabled={busy} onClick={() => onAccept(offer.id)}>
            Accept
          </PillButton>
        </div>
      )}
    </article>
  )
}
