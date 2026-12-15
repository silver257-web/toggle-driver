// Offers (Stage 10) — targeted offers management, admin side.
//
// Create offers with a reward, eligibility (individual approved
// drivers or all approved drivers), start / end dates, and publish
// now, schedule, or save as a draft. Publish / pause / cancel /
// mark expired, edit drafts, change who is eligible, track each
// driver's accept / decline / no-answer yet, and send eligible
// drivers an in-app notification about an offer.
//
// Offers stay separate from assignments: creating or publishing an
// offer never assigns work and never broadcasts a delivery. What a
// driver sees is decided by the rows written here (see
// src/lib/offersData.ts) and read by the driver side in Stage 4 —
// an offer is visible only while 'active', eligible, and inside its
// dates.
//
// Writes need the offers.manage permission (checked first in the
// data layer, enforced by RLS too); sending the offer notification
// needs notifications.manage. Admins without a permission see a
// plain note instead of the controls.

import { useState, type FormEvent } from 'react'
import { useAdmin } from '../../hooks/useAdmin'
import { useLiveData } from '../../hooks/useLiveData'
import {
  createOffer,
  listOffers,
  loadOfferDetail,
  loadTargetableDrivers,
  notifyOfferDrivers,
  offerResponseLabel,
  offerStatusLabel,
  offerStatusTone,
  setOfferEligibility,
  setOfferStatus,
  updateOfferDraft,
  type OfferPublishMode,
  type OfferStatusAction,
  type OfferWithStats,
} from '../../lib/offersData'
import { displayName, type DriverListItem } from '../../lib/adminData'
import { emailResultNote } from '../../lib/emailNotifications'
import {
  formatDate,
  formatDateTime,
  friendlyError,
  isoToLocalInput,
  localInputToIso,
  money,
} from '../../lib/format'
import { StatusBadge } from '../../components/StatusBadge'
import Field from '../../components/Field'
import PillButton from '../../components/PillButton'
import routeIcon from '../../assets/icon-delivery-route.svg'
import DriverPicker from '../../components/DriverPicker'
import LoadingScreen from '../../components/LoadingScreen'

type OfferFilter = 'all' | 'draft' | 'active' | 'paused' | 'expired' | 'cancelled' | 'ended'

const FILTERS: Array<{ key: OfferFilter; label: string }> = [
  { key: 'all', label: 'All offers' },
  { key: 'draft', label: 'Drafts' },
  { key: 'active', label: 'Active' },
  { key: 'paused', label: 'Paused' },
  { key: 'expired', label: 'Expired' },
  { key: 'cancelled', label: 'Cancelled' },
  { key: 'ended', label: 'Ended, not yet marked expired' },
]

const STATUS_ACTIONS: Array<{
  action: OfferStatusAction
  label: string
  from: Array<OfferWithStats['offer']['status']>
}> = [
  { action: 'publish', label: 'Publish', from: ['draft', 'paused'] },
  { action: 'pause', label: 'Pause', from: ['active'] },
  { action: 'cancel', label: 'Cancel', from: ['draft', 'paused', 'active'] },
  { action: 'expire', label: 'Mark expired', from: ['active', 'paused'] },
]

// ---------------------------------------------------------- create form ----

function CreateOfferForm({
  drivers,
  onCreated,
}: {
  drivers: DriverListItem[]
  onCreated: () => void
}) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [reward, setReward] = useState('')
  const [publishMode, setPublishMode] = useState<OfferPublishMode>('now')
  const [startsAt, setStartsAt] = useState('')
  const [endsAt, setEndsAt] = useState('')
  const [allApproved, setAllApproved] = useState(true)
  const [selected, setSelected] = useState<string[]>([])
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  function toggleDriver(driverId: string) {
    setSelected((prev) =>
      prev.includes(driverId)
        ? prev.filter((id) => id !== driverId)
        : [...prev, driverId],
    )
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await createOffer({
        title,
        description,
        rewardDollars: reward,
        publishMode,
        startsAt: localInputToIso(startsAt),
        endsAt: localInputToIso(endsAt),
        driverIds: selected,
        allApproved,
        eligibilityReason: reason,
      })
      setNotice(
        publishMode === 'draft'
          ? 'Draft offer saved. Publish it when it is ready.'
          : publishMode === 'scheduled'
            ? 'Offer scheduled. Eligible drivers will see it when the start date arrives.'
            : 'Offer published. Eligible drivers can see it now.',
      )
      setTitle('')
      setDescription('')
      setReward('')
      setStartsAt('')
      setEndsAt('')
      setSelected([])
      setReason('')
      onCreated()
    } catch (err) {
      setError(friendlyError(err, 'Could not create this offer. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h3>Create an offer</h3>
      <p className="offer-meta">
        An offer is a reward for drivers — it never assigns a delivery
        and never sends work to drivers. Drivers see it only while it
        is active, they are eligible, and the dates cover today.
      </p>
      <Field
        label="Title"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Weekend bonus"
        required
      />
      <label className="field">
        <span>Description</span>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={3}
          placeholder="What the offer is for, and any conditions."
        />
      </label>
      <Field
        label="Reward ($)"
        inputMode="decimal"
        value={reward}
        onChange={(e) => setReward(e.target.value)}
        placeholder="12.50"
        required
      />
      <label className="field">
        <span>Publish</span>
        <select
          value={publishMode}
          onChange={(e) =>
            setPublishMode(e.target.value as OfferPublishMode)
          }
        >
          <option value="now">Publish now</option>
          <option value="scheduled">Schedule for a start date</option>
          <option value="draft">Save as draft</option>
        </select>
      </label>
      <Field
        label="Start date and time"
        type="datetime-local"
        value={startsAt}
        onChange={(e) => setStartsAt(e.target.value)}
      />
      <Field
        label="End date and time"
        type="datetime-local"
        value={endsAt}
        onChange={(e) => setEndsAt(e.target.value)}
      />
      <DriverPicker
        drivers={drivers}
        selected={selected}
        allApproved={allApproved}
        onToggle={toggleDriver}
        onToggleAll={setAllApproved}
      />
      <Field
        label="Eligibility reason (shown to the driver, optional)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="For drivers who completed deliveries this week"
      />
      {error && <p className="error">{error}</p>}
      {notice && <p className="empty">{notice}</p>}
      <PillButton type="submit" disabled={busy}>
        {busy
          ? 'Saving…'
          : publishMode === 'draft'
            ? 'Save draft'
            : publishMode === 'scheduled'
              ? 'Schedule offer'
              : 'Publish offer'}
      </PillButton>
    </form>
  )
}

// ------------------------------------------------------------ offer card ---

function OfferCard({
  item,
  canManage,
  canNotify,
  drivers,
  onChanged,
}: {
  item: OfferWithStats
  canManage: boolean
  canNotify: boolean
  drivers: DriverListItem[]
  onChanged: () => void
}) {
  const { offer } = item
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  const [managing, setManaging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [detail, setDetail] = useState<OfferWithStats | null>(null)

  const [editTitle, setEditTitle] = useState(offer.title)
  const [editDescription, setEditDescription] = useState(
    offer.description ?? '',
  )
  const [editReward, setEditReward] = useState(offer.incentive_amount.toFixed(2))
  const [editStartsAt, setEditStartsAt] = useState(
    isoToLocalInput(offer.starts_at),
  )
  const [editEndsAt, setEditEndsAt] = useState(isoToLocalInput(offer.ends_at))

  const [manageAll, setManageAll] = useState(false)
  const [manageSelected, setManageSelected] = useState<string[]>(
    item.eligible.map((e) => e.driver.driver.id),
  )
  const [manageReason, setManageReason] = useState(
    item.eligible[0]?.reason ?? '',
  )

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
      setNotice(done)
      onChanged()
    } catch (err) {
      setError(friendlyError(err, 'Could not save that change. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  async function notifyDrivers() {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await notifyOfferDrivers(offer.id)
      setNotice(
        `Eligible drivers have been notified about this offer in the app.${emailResultNote(result.email)}`,
      )
      onChanged()
    } catch (err) {
      setError(friendlyError(err, 'Could not save that change. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  async function toggleExpanded() {
    if (!expanded) {
      setBusy(true)
      try {
        setDetail(await loadOfferDetail(offer.id))
      } catch (err) {
        setError(
          friendlyError(err, 'Could not load this offer. Try again.'),
        )
        setBusy(false)
        return
      } finally {
        setBusy(false)
      }
    }
    setExpanded(!expanded)
  }

  const shown = detail ?? item

  return (
    <article className="card">
      <div className="offer-top">
        <div>
          <h3>{offer.title}</h3>
          <p className="offer-meta">
            Reward {money(offer.incentive_amount)}
            {offer.starts_at ? ` • From ${formatDate(offer.starts_at)}` : ''}
            {offer.ends_at ? ` • Ends ${formatDate(offer.ends_at)}` : ''}
            {item.hasEnded
              ? ' • End date passed — drivers can no longer see it'
              : ''}
          </p>
        </div>
        <StatusBadge
          label={
            item.hasEnded
              ? 'Ended'
              : offerStatusLabel(offer.status)
          }
          tone={offerStatusTone(offer.status)}
        />
      </div>
      {offer.description && <p className="offer-meta">{offer.description}</p>}
      <p className="offer-meta">
        {item.eligible.length} eligible driver
        {item.eligible.length === 1 ? '' : 's'} • {item.acceptedCount}{' '}
        accepted • {item.declinedCount} declined • {item.awaitingCount}{' '}
        waiting for an answer
      </p>

      {error && <p className="error">{error}</p>}
      {notice && <p className="empty">{notice}</p>}

      {canManage && (
        <p className="offer-actions">
          {STATUS_ACTIONS.filter((a) => a.from.includes(offer.status)).map(
            (a) => (
              <button
                key={a.action}
                type="button"
                className="link"
                disabled={busy}
                onClick={() =>
                  void run(
                    () => setOfferStatus(offer.id, a.action),
                    a.action === 'publish'
                      ? 'Offer published. Eligible drivers can see it now.'
                      : a.action === 'pause'
                        ? 'Offer paused. Drivers can no longer see it.'
                        : a.action === 'cancel'
                          ? 'Offer cancelled.'
                          : 'Offer marked expired.',
                  )
                }
              >
                {a.label}
              </button>
            ),
          )}
          {offer.status === 'draft' && (
            <button
              type="button"
              className="link"
              disabled={busy}
              onClick={() => setEditing(!editing)}
            >
              {editing ? 'Close editor' : 'Edit draft'}
            </button>
          )}
          {offer.status !== 'cancelled' && offer.status !== 'expired' && (
            <button
              type="button"
              className="link"
              disabled={busy}
              onClick={() => setManaging(!managing)}
            >
              {managing ? 'Close driver list' : 'Change drivers'}
            </button>
          )}
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() => void toggleExpanded()}
          >
            {expanded ? 'Hide responses' : 'View responses'}
          </button>
        </p>
      )}
      {canNotify && offer.status === 'active' && (
        <p className="offer-actions">
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() => void notifyDrivers()}
          >
            Notify eligible drivers
          </button>
        </p>
      )}
      {!canManage && !canNotify && (
        <p className="empty">
          Viewing only — managing offers needs the offers.manage
          permission.
        </p>
      )}

      {editing && canManage && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void run(
              () =>
                updateOfferDraft(offer.id, {
                  title: editTitle,
                  description: editDescription,
                  rewardDollars: editReward,
                  startsAt: localInputToIso(editStartsAt),
                  endsAt: localInputToIso(editEndsAt),
                }).then(() => setEditing(false)),
              'Draft updated.',
            )
          }}
        >
          <Field
            label="Title"
            value={editTitle}
            onChange={(e) => setEditTitle(e.target.value)}
            required
          />
          <label className="field">
            <span>Description</span>
            <textarea
              value={editDescription}
              onChange={(e) => setEditDescription(e.target.value)}
              rows={3}
            />
          </label>
          <Field
            label="Reward ($)"
            inputMode="decimal"
            value={editReward}
            onChange={(e) => setEditReward(e.target.value)}
            required
          />
          <Field
            label="Start date and time"
            type="datetime-local"
            value={editStartsAt}
            onChange={(e) => setEditStartsAt(e.target.value)}
          />
          <Field
            label="End date and time"
            type="datetime-local"
            value={editEndsAt}
            onChange={(e) => setEditEndsAt(e.target.value)}
          />
          <PillButton type="submit" disabled={busy}>
            Save draft changes
          </PillButton>
        </form>
      )}

      {managing && canManage && (
        <div>
          <DriverPicker
            drivers={drivers}
            selected={manageSelected}
            allApproved={manageAll}
            onToggle={(id) =>
              setManageSelected((prev) =>
                prev.includes(id)
                  ? prev.filter((x) => x !== id)
                  : [...prev, id],
              )
            }
            onToggleAll={setManageAll}
          />
          <Field
            label="Eligibility reason (shown to the driver, optional)"
            value={manageReason}
            onChange={(e) => setManageReason(e.target.value)}
          />
          <PillButton
            disabled={busy}
            onClick={() =>
              void run(
                () =>
                  setOfferEligibility(offer.id, {
                    driverIds: manageSelected,
                    allApproved: manageAll,
                    reason: manageReason,
                  }).then(() => setManaging(false)),
                'Eligible drivers updated.',
              )
            }
          >
            Save drivers
          </PillButton>
          <p className="offer-meta">
            Drivers removed here stop seeing the offer. Their past
            answers stay on record below.
          </p>
        </div>
      )}

      {expanded && (
        <div>
          <h2 className="section-title">Responses</h2>
          {shown.eligible.length === 0 && (
            <p className="empty">
              No eligible drivers for this offer yet.
            </p>
          )}
          {shown.eligible.map((entry) => {
            const response = shown.responses.find(
              (r) => r.driver_id === entry.driver.driver.id,
            )
            return (
              <p key={entry.driver.driver.id} className="offer-meta">
                {displayName(entry.driver.account, 'Unknown')} —{' '}
                {entry.driver.account?.email ?? 'No email on file'} •{' '}
                {response
                  ? offerResponseLabel(response.status)
                  : 'No answer yet'}
                {response?.responded_at
                  ? ` • ${formatDateTime(response.responded_at)}`
                  : ''}
                {entry.reason ? ` • ${entry.reason}` : ''}
              </p>
            )
          })}
          {shown.responses
            .filter(
              (r) =>
                !shown.eligible.some((e) => e.driver.driver.id === r.driver_id),
            )
            .map((response) => (
              <p key={response.id} className="offer-meta">
                A driver who is no longer eligible •{' '}
                {offerResponseLabel(response.status)}
                {response.responded_at
                  ? ` • ${formatDateTime(response.responded_at)}`
                  : ''}
              </p>
            ))}
        </div>
      )}
    </article>
  )
}

// ------------------------------------------------------------------ page ---

export default function Offers() {
  const { hasPermission } = useAdmin()
  const canManage = hasPermission('offers.manage')
  const canNotify = hasPermission('notifications.manage')
  const [filter, setFilter] = useState<OfferFilter>('all')

  const { data, loading, error, refresh } = useLiveData<OfferWithStats[]>(
    () => listOffers(),
    [],
    'Could not load offers. Try again.',
  )
  const { data: drivers } = useLiveData<DriverListItem[]>(
    () => loadTargetableDrivers(),
    [],
    'Could not load drivers. Try again.',
  )

  if (loading) {
    return (
      <section>
        <h1>Offers</h1>
        <p className="empty"><LoadingScreen size="sm" /></p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section>
        <h1>Offers</h1>
        <p className="error">{error || 'Could not load offers.'}</p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
      </section>
    )
  }

  const filtered = data.filter((item) => {
    if (filter === 'all') return true
    if (filter === 'ended') return item.hasEnded
    return item.offer.status === filter
  })

  return (
    <section>
      <img src={routeIcon} alt="" width={72} height={72} />
      <h1>Offers</h1>
      <p className="page-intro">
        Create targeted offers with a reward for approved drivers.
        Offers are never work assignments — they never assign a
        delivery and never send work to drivers.
      </p>

      {!canManage && (
        <p className="empty">
          Creating and managing offers needs the offers.manage
          permission. You can view offers here, but you cannot change
          them — ask a Super Admin to grant it to your role.
        </p>
      )}
      {canManage && (
        <CreateOfferForm
          drivers={drivers ?? []}
          onCreated={() => void refresh()}
        />
      )}

      <h2 className="section-title">All offers</h2>
      <label className="field">
        <span>Show</span>
        <select
          value={filter}
          onChange={(e) => setFilter(e.target.value as OfferFilter)}
        >
          {FILTERS.map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
        </select>
      </label>

      {filtered.length === 0 && (
        <p className="empty">
          {filter === 'all'
            ? 'No offers yet. Create the first one above.'
            : 'No offers match this filter.'}
        </p>
      )}
      {filtered.map((item) => (
        <OfferCard
          key={item.offer.id}
          item={item}
          canManage={canManage}
          canNotify={canNotify}
          drivers={drivers ?? []}
          onChanged={() => void refresh()}
        />
      ))}
    </section>
  )
}
