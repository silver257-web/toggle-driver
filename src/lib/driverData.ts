// Stage 4 data layer — Driver Portal on live Supabase data.
//
// Every function here is scoped to the signed-in driver: callers pass
// the auth user id and/or the driver's driver_profiles.id, and the
// queries filter on those ids. Row Level Security is the second layer —
// even a bug here cannot read another driver's rows.
//
// RLS rules that shape this module (migrations 0002_rls.sql and
// 0004_functions.sql — see docs/BACKEND.md for the full table):
//
// * Drivers NEVER update deliveries.status. There is no driver UPDATE
//   policy on deliveries at all. Delivery progress is recorded by
//   inserting delivery_events rows (allowed for the driver's own
//   assigned deliveries); since migration 0013 (Stage 12 fix) a
//   database trigger syncs deliveries.status from those events, so a
//   driver stepping through Assignments ends with the delivery
//   actually 'delivered'. The UI derives the current delivery step
//   from the latest delivery_event, never from deliveries.status.
// * delivery_assignments: drivers may UPDATE only their own rows and
//   only to status 'accepted' or 'declined' (guard_assignment_response
//   blocks changing any other column). No driver INSERT — a driver can
//   never assign a delivery to themselves.
// * driver_earnings / earnings_adjustments / payouts /
//   payout_transactions: NO driver write policy. Read-only here.
// * notifications: drivers may UPDATE only is_read / read_at on their
//   own rows (guard_notification_content blocks title/body changes).
// * driver_profiles: drivers may update their own details but NOT
//   status / approved_at / approved_by / rejection / suspension fields.
// * driver_documents: drivers may re-upload (bucket/path/file) but NOT
//   change status / review fields.
// * driver_vehicles / driver_availability: full CRUD on own rows.
// * proof_of_delivery: drivers may INSERT for their own assigned
//   deliveries. The proof-of-delivery bucket is private — signed URLs
//   only.
// * support_tickets: drivers may INSERT their own; support_messages:
//   drivers may INSERT on their own tickets with sender_id = their
//   auth user id.
// * Availability is driver-facing ONLY. Setting is_online never
//   triggers automatic assignment — assignments are created manually
//   by dispatch (Stage 5+). See docs/BACKEND.md.

import { supabase } from './supabase'
import { displayPayoutStatus } from './format'
import type { EarningsPoint, EarningsRange } from '../types'
import type {
  DeliveryAssignmentRow,
  DeliveryEventRow,
  DeliveryItemRow,
  DeliveryRow,
  DeliveryStatus,
  DriverAvailabilityRow,
  DriverEarningRow,
  DriverOfferRow,
  DriverVehicleRow,
  EarningsAdjustmentRow,
  NotificationRow,
  OfferResponseRow,
  OfferResponseStatus,
  PayoutRow,
  PayoutTransactionRow,
  SupportMessageRow,
  SupportTicketRow,
} from './database.types'

export const PROOF_OF_DELIVERY_BUCKET = 'proof-of-delivery'

/** MIME types the proof-of-delivery bucket accepts (migration 0003). */
export const ALLOWED_PROOF_TYPES = ['image/jpeg', 'image/png'] as const

/** Max file size the proof-of-delivery bucket accepts: 10 MB. */
export const MAX_PROOF_SIZE = 10 * 1024 * 1024

// ------------------------------------------------------------ driver id --

/** The driver_profiles.id for an auth user id, or null if none exists. */
export async function getDriverId(userId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('driver_profiles')
    .select('id')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw error
  return data?.id ?? null
}

// ----------------------------------------------------------- assignments --

export interface AssignmentWithDelivery {
  assignment: DeliveryAssignmentRow
  /** Null when RLS hides the delivery — that happens for declined,
   *  cancelled or reassigned assignments, whose delivery is only
   *  visible while the assignment is offered / accepted / completed
   *  (is_assigned_driver in 0002_rls.sql). */
  delivery: DeliveryRow | null
  items: DeliveryItemRow[]
  /** All events for this assignment, newest first. */
  events: DeliveryEventRow[]
  /** The latest event, or null when no progress has been logged yet. */
  latestEvent: DeliveryEventRow | null
}

/**
 * The delivery workflow, in the valid order from
 * validate_delivery_status_transition() (0004_functions.sql).
 * The driver records progress by inserting a delivery_event with
 * event_type and status_after set to the next step. 'failed' is
 * allowed from picked_up / in_transit / arrived_at_destination;
 * 'cancelled' is admin-side only and never appears here.
 */
export const DELIVERY_STEPS: Array<{
  status: DeliveryStatus
  label: string
  action: string
}> = [
  { status: 'accepted', label: 'Accepted', action: 'Accept' },
  {
    status: 'en_route_to_pickup',
    label: 'Heading to pickup',
    action: 'Head to pickup',
  },
  {
    status: 'arrived_at_pickup',
    label: 'Arrived at pickup',
    action: 'Arrived at pickup',
  },
  { status: 'picked_up', label: 'Picked up', action: 'Picked up' },
  { status: 'in_transit', label: 'On the way', action: 'On the way' },
  {
    status: 'arrived_at_destination',
    label: 'Arrived at destination',
    action: 'Arrived at destination',
  },
  { status: 'delivered', label: 'Delivered', action: 'Mark delivered' },
]

/** Index into DELIVERY_STEPS for the latest event, or -1 before any
 *  progress has been logged (assignment accepted, no events yet). */
export function stepIndexForEvent(
  event: DeliveryEventRow | null,
): number {
  if (!event?.status_after) return -1
  if (event.status_after === 'failed') return -2
  return DELIVERY_STEPS.findIndex((s) => s.status === event.status_after)
}

/** Load all of the driver's assignments with their deliveries, items
 *  and events. Tables are queried separately and joined in code —
 *  the typed client declares no embedded relations, so a single
 *  nested select would not type-check. */
export async function loadAssignments(
  driverId: string,
): Promise<AssignmentWithDelivery[]> {
  const { data: assignments, error } = await supabase
    .from('delivery_assignments')
    .select('*')
    .eq('driver_id', driverId)
    .order('assigned_at', { ascending: false })
  if (error) throw error
  if (!assignments || assignments.length === 0) return []

  const deliveryIds = assignments.map((a) => a.delivery_id)
  const assignmentIds = assignments.map((a) => a.id)

  const [{ data: deliveries }, { data: items }, { data: events }] =
    await Promise.all([
      supabase.from('deliveries').select('*').in('id', deliveryIds),
      supabase
        .from('delivery_items')
        .select('*')
        .in('delivery_id', deliveryIds),
      supabase
        .from('delivery_events')
        .select('*')
        .in('assignment_id', assignmentIds)
        .order('created_at', { ascending: false }),
    ])

  const deliveryById = new Map((deliveries ?? []).map((d) => [d.id, d]))
  const itemsByDelivery = new Map<string, DeliveryItemRow[]>()
  for (const item of items ?? []) {
    const list = itemsByDelivery.get(item.delivery_id) ?? []
    list.push(item)
    itemsByDelivery.set(item.delivery_id, list)
  }
  const eventsByAssignment = new Map<string, DeliveryEventRow[]>()
  for (const event of events ?? []) {
    if (!event.assignment_id) continue
    const list = eventsByAssignment.get(event.assignment_id) ?? []
    list.push(event)
    eventsByAssignment.set(event.assignment_id, list)
  }

  return assignments.map((assignment) => {
    const assignmentEvents = eventsByAssignment.get(assignment.id) ?? []
    return {
      assignment,
      delivery: deliveryById.get(assignment.delivery_id) ?? null,
      items: itemsByDelivery.get(assignment.delivery_id) ?? [],
      events: assignmentEvents,
      latestEvent: assignmentEvents[0] ?? null,
    }
  })
}

/**
 * Accept or decline an offered assignment. Only the status column is
 * sent — the RLS policy and guard_assignment_response() block changing
 * any other column, and responded_at is set by the driver too (it is
 * a response field, not a guarded one).
 */
export async function respondToAssignment(
  assignmentId: string,
  response: 'accepted' | 'declined',
): Promise<void> {
  const { error } = await supabase
    .from('delivery_assignments')
    .update({ status: response, responded_at: new Date().toISOString() })
    .eq('id', assignmentId)
  if (error) throw error
}

/**
 * Record one step of delivery progress. This INSERT is the only way a
 * driver moves a delivery forward — deliveries.status itself is never
 * touched from the portal. The event's status_after must be the next
 * step after the current one (DELIVERY_STEPS order); 'failed' is
 * allowed from picked_up / in_transit / arrived_at_destination.
 */
export async function logDeliveryEvent(
  input: {
    deliveryId: string
    assignmentId: string
    driverId: string
    statusAfter: DeliveryStatus
    note?: string | null
  },
): Promise<DeliveryEventRow> {
  const { data, error } = await supabase
    .from('delivery_events')
    .insert({
      delivery_id: input.deliveryId,
      assignment_id: input.assignmentId,
      driver_id: input.driverId,
      event_type: input.statusAfter,
      status_after: input.statusAfter,
      note: input.note ?? null,
    })
    .select()
    .single()
  if (error) throw error
  return data
}

/**
 * Upload a pickup/delivery photo to the private proof-of-delivery
 * bucket and record it. Path convention (enforced by the storage
 * policy): the first folder must be the uploading user's Auth id.
 * Evidence is append-only — there is no update or delete path.
 */
export async function uploadProofOfDelivery(
  userId: string,
  driverId: string,
  deliveryId: string,
  assignmentId: string,
  file: File,
  notes?: string,
): Promise<{ rowId: string; viewUrl: string | null }> {
  if (
    !ALLOWED_PROOF_TYPES.includes(file.type as (typeof ALLOWED_PROOF_TYPES)[number])
  ) {
    throw new Error(
      'That file type is not accepted. Upload a JPEG or PNG photo.',
    )
  }
  if (file.size > MAX_PROOF_SIZE) {
    throw new Error(
      'That photo is larger than 10 MB. Upload a smaller photo.',
    )
  }
  const safeName = file.name
    .split(/[\\/]/)
    .pop()
    ?.replace(/[^A-Za-z0-9._-]+/g, '-') || 'photo'
  const storagePath = `${userId}/${deliveryId}-${Date.now()}-${safeName}`
  const { error: uploadError } = await supabase.storage
    .from(PROOF_OF_DELIVERY_BUCKET)
    .upload(storagePath, file, { upsert: false })
  if (uploadError) throw uploadError

  const { data, error } = await supabase
    .from('proof_of_delivery')
    .insert({
      delivery_id: deliveryId,
      assignment_id: assignmentId,
      driver_id: driverId,
      storage_bucket: PROOF_OF_DELIVERY_BUCKET,
      storage_path: storagePath,
      file_name: file.name,
      notes: notes?.trim() ? notes.trim() : null,
    })
    .select('id')
    .single()
  if (error) throw error

  const { data: signed } = await supabase.storage
    .from(PROOF_OF_DELIVERY_BUCKET)
    .createSignedUrl(storagePath, 60)
  return { rowId: data.id, viewUrl: signed?.signedUrl ?? null }
}

/** Short-lived signed URL (60 seconds) to view a proof photo. */
export async function createProofViewUrl(
  storagePath: string,
): Promise<string | null> {
  const { data, error } = await supabase.storage
    .from(PROOF_OF_DELIVERY_BUCKET)
    .createSignedUrl(storagePath, 60)
  if (error) return null
  return data.signedUrl
}

// -------------------------------------------------------------- earnings --

export interface EarningsSummary {
  rows: DriverEarningRow[]
  adjustments: EarningsAdjustmentRow[]
  /** All earnings + adjustments. */
  total: number
  /** All earnings + adjustments, minus payouts that are under
   *  review, processing or paid out, plus refunded/reversed amounts
   *  — the same formula as the admin side (src/lib/financeData.ts). */
  available: number
  /** Earnings already included in a payout (payout_id set). */
  inPayouts: number
  byType: Record<string, number>
}

export async function loadEarnings(
  driverId: string,
): Promise<EarningsSummary> {
  const [
    { data: rows, error: rowsError },
    { data: adjustments, error: adjError },
    { data: payouts, error: payoutsError },
  ] = await Promise.all([
    supabase
      .from('driver_earnings')
      .select('*')
      .eq('driver_id', driverId)
      .order('created_at', { ascending: false }),
    supabase
      .from('earnings_adjustments')
      .select('*')
      .eq('driver_id', driverId)
      .order('created_at', { ascending: false }),
    supabase
      .from('payouts')
      .select('id,amount,status')
      .eq('driver_id', driverId),
  ])
  if (rowsError) throw rowsError
  if (adjError) throw adjError
  if (payoutsError) throw payoutsError

  const list = rows ?? []
  const adjList = adjustments ?? []
  const byType: Record<string, number> = {}
  for (const row of list) {
    byType[row.earning_type] = (byType[row.earning_type] ?? 0) + row.amount
  }
  const adjustmentTotal = adjList.reduce((s, a) => s + a.amount, 0)

  // The available balance uses the SAME formula as the admin side
  // (src/lib/financeData.ts), in integer cents: all earnings plus
  // all adjustments, minus payouts with status under_review /
  // processing / paid_out, plus refunded / reversed transactions on
  // those payouts. A payout created by approving a delivery
  // therefore reduces what the driver sees as available. Amounts
  // are converted back to dollars for the returned shape, which is
  // unchanged. "In payouts" is the earnings rows that already have
  // a payout_id set — the earnings actually linked to a payout.
  const toCents = (n: number): number => Math.round(n * 100)
  const committed = (payouts ?? []).filter((p) =>
    ['under_review', 'processing', 'paid_out'].includes(p.status),
  )
  let refundedCents = 0
  if (committed.length > 0) {
    const { data: transactions, error: txError } = await supabase
      .from('payout_transactions')
      .select('amount,transaction_type')
      .in(
        'payout_id',
        committed.map((p) => p.id),
      )
      .in('transaction_type', ['refunded', 'reversed'])
    if (txError) throw txError
    refundedCents = (transactions ?? []).reduce(
      (s, t) => s + toCents(t.amount),
      0,
    )
  }
  const earningsCents = list.reduce((s, r) => s + toCents(r.amount), 0)
  const adjustmentsCents = toCents(adjustmentTotal)
  const committedCents = committed.reduce((s, p) => s + toCents(p.amount), 0)
  const availableCents =
    earningsCents + adjustmentsCents - committedCents + refundedCents
  // Earnings already linked to a payout (payout_id set).
  const inPayoutsCents = list
    .filter((r) => r.payout_id)
    .reduce((s, r) => s + toCents(r.amount), 0)

  return {
    rows: list,
    adjustments: adjList,
    total: list.reduce((s, r) => s + r.amount, 0) + adjustmentTotal,
    available: availableCents / 100,
    inPayouts: inPayoutsCents / 100,
    byType,
  }
}

/**
 * Chart points from live earning rows. Week: the last 7 days, one
 * bar per day (weekday label). Month: the last 4 weeks, one bar per
 * 7-day block, most recent last. Days/weeks with no earnings show
 * $0.00 — no values are invented.
 */
export function earningsChartPoints(
  rows: DriverEarningRow[],
  range: EarningsRange,
): EarningsPoint[] {
  const now = new Date()
  if (range === 'week') {
    const days: EarningsPoint[] = []
    for (let i = 6; i >= 0; i--) {
      const day = new Date(now)
      day.setDate(now.getDate() - i)
      day.setHours(0, 0, 0, 0)
      const next = new Date(day)
      next.setDate(day.getDate() + 1)
      const amount = rows
        .filter((r) => {
          const t = new Date(r.created_at)
          return t >= day && t < next
        })
        .reduce((s, r) => s + r.amount, 0)
      days.push({
        day: day.toLocaleDateString('en-US', { weekday: 'short' }),
        amount,
      })
    }
    return days
  }
  const weeks: EarningsPoint[] = []
  for (let i = 3; i >= 0; i--) {
    const end = new Date(now)
    end.setDate(now.getDate() - i * 7)
    end.setHours(23, 59, 59, 999)
    const start = new Date(end)
    start.setDate(end.getDate() - 6)
    start.setHours(0, 0, 0, 0)
    const amount = rows
      .filter((r) => {
        const t = new Date(r.created_at)
        return t >= start && t <= end
      })
      .reduce((s, r) => s + r.amount, 0)
    weeks.push({ day: `Wk ${4 - i}`, amount })
  }
  return weeks
}

// --------------------------------------------------------------- payouts --

export interface PayoutWithTransactions {
  payout: PayoutRow
  transactions: PayoutTransactionRow[]
  /** Display status derived from the ledger by the one shared
   *  helper both sides use (displayPayoutStatus in
   *  src/lib/format.ts): a fully refunded + reversed payout reports
   *  'Reversed', not 'Paid out', and a failed-then-paid payout
   *  reports 'Paid out'. The stored payouts.status is unchanged. */
  displayStatus: string
  /** The delivery this payout pays for — payouts.delivery_id
   *  first (migration 0007), then the linked earnings rows (see
   *  resolvePayoutDeliveries in src/lib/financeData.ts). Null only
   *  when the payout is genuinely unlinked. */
  deliveryReference: string | null
  deliveryId: string | null
}

export async function loadPayouts(
  driverId: string,
): Promise<PayoutWithTransactions[]> {
  const { data: payouts, error } = await supabase
    .from('payouts')
    .select('*')
    .eq('driver_id', driverId)
    .order('created_at', { ascending: false })
  if (error) throw error
  if (!payouts || payouts.length === 0) return []

  const { data: transactions, error: txError } = await supabase
    .from('payout_transactions')
    .select('*')
    .in(
      'payout_id',
      payouts.map((p) => p.id),
    )
    .order('created_at', { ascending: true })
  if (txError) throw txError

  const txByPayout = new Map<string, PayoutTransactionRow[]>()
  for (const tx of transactions ?? []) {
    const list = txByPayout.get(tx.payout_id) ?? []
    list.push(tx)
    txByPayout.set(tx.payout_id, list)
  }

  // Resolve each payout's delivery: payouts.delivery_id first
  // (migration 0007), then the linked earnings rows for payouts
  // created before the direct link was written.
  const { data: earnings, error: earningsError } = await supabase
    .from('driver_earnings')
    .select('payout_id,delivery_id')
    .in(
      'payout_id',
      payouts.map((p) => p.id),
    )
  if (earningsError) throw earningsError
  const deliveryIdByPayout = new Map<string, string>()
  for (const e of earnings ?? []) {
    if (e.payout_id && e.delivery_id && !deliveryIdByPayout.has(e.payout_id)) {
      deliveryIdByPayout.set(e.payout_id, e.delivery_id)
    }
  }
  let referenceById = new Map<string, string>()
  const allDeliveryIds = [
    ...new Set([
      ...payouts
        .map((p) => p.delivery_id)
        .filter((id): id is string => Boolean(id)),
      ...deliveryIdByPayout.values(),
    ]),
  ]
  if (allDeliveryIds.length > 0) {
    const { data: deliveries, error: deliveryError } = await supabase
      .from('deliveries')
      .select('id,reference_number')
      .in('id', allDeliveryIds)
    if (deliveryError) throw deliveryError
    referenceById = new Map(
      (deliveries ?? []).map((d) => [d.id, d.reference_number]),
    )
  }

  return payouts.map((payout) => {
    const deliveryId =
      payout.delivery_id ?? deliveryIdByPayout.get(payout.id) ?? null
    const txs = txByPayout.get(payout.id) ?? []
    return {
      payout,
      transactions: txs,
      displayStatus: displayPayoutStatus(payout, txs),
      deliveryReference: deliveryId
        ? (referenceById.get(deliveryId) ?? null)
        : null,
      deliveryId,
    }
  })
}

// ---------------------------------------------------------------- offers --

export interface LiveOffer {
  offer: DriverOfferRow
  /** The driver's response, if they have answered this offer. */
  response: OfferResponseRow | null
  /** Why the driver is eligible, when the eligibility row says so. */
  eligibilityReason: string | null
}

/**
 * Active offers the driver is eligible for. Eligibility is decided
 * server-side in offer_eligibility (admin-managed); the RLS policy on
 * driver_offers only returns active offers with an eligible row for
 * this driver. Offers the driver already answered stay visible with
 * their response status.
 */
export async function loadOffers(driverId: string): Promise<LiveOffer[]> {
  const { data: eligibility, error: eligError } = await supabase
    .from('offer_eligibility')
    .select('*')
    .eq('driver_id', driverId)
    .eq('eligible', true)
  if (eligError) throw eligError
  if (!eligibility || eligibility.length === 0) return []

  const offerIds = eligibility.map((e) => e.offer_id)
  const { data: offers, error: offersError } = await supabase
    .from('driver_offers')
    .select('*')
    .in('id', offerIds)
    .eq('status', 'active')
    .order('ends_at', { ascending: true, nullsFirst: false })
  if (offersError) throw offersError

  const responseMap = await loadOfferResponses(driverId, offerIds)
  const reasonByOffer = new Map(
    eligibility.map((e) => [e.offer_id, e.reason]),
  )
  const now = new Date()
  return (offers ?? [])
    .filter((offer) => {
      if (offer.starts_at && new Date(offer.starts_at) > now) return false
      if (offer.ends_at && new Date(offer.ends_at) < now) return false
      return true
    })
    .map((offer) => ({
      offer,
      response: responseMap.get(offer.id) ?? null,
      eligibilityReason: reasonByOffer.get(offer.id) ?? null,
    }))
}

async function loadOfferResponses(
  driverId: string,
  offerIds: string[],
): Promise<Map<string, OfferResponseRow>> {
  const { data, error } = await supabase
    .from('offer_responses')
    .select('*')
    .eq('driver_id', driverId)
    .in('offer_id', offerIds)
  if (error) throw error
  return new Map((data ?? []).map((r) => [r.offer_id, r]))
}

/**
 * Accept or decline an offer. Upsert on the (offer_id, driver_id)
 * unique pair: a driver answers each offer once and may change their
 * answer while it is still active. Only status 'accepted' /
 * 'declined' is allowed by the RLS policy.
 */
export async function respondToOffer(
  offerId: string,
  driverId: string,
  response: 'accepted' | 'declined',
): Promise<void> {
  const { error } = await supabase.from('offer_responses').upsert(
    {
      offer_id: offerId,
      driver_id: driverId,
      status: response as OfferResponseStatus,
      responded_at: new Date().toISOString(),
    },
    { onConflict: 'offer_id,driver_id' },
  )
  if (error) throw error
}

// --------------------------------------------------------- notifications --

export async function loadNotifications(
  userId: string,
): Promise<NotificationRow[]> {
  const { data, error } = await supabase
    .from('notifications')
    .select('*')
    .eq('user_id', userId)
    .eq('channel', 'in_app')
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(100)
  if (error) throw error
  return data ?? []
}

/** Count unread in-app notifications (sidebar badge). */
export async function loadUnreadCount(userId: string): Promise<number> {
  const { count, error } = await supabase
    .from('notifications')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('channel', 'in_app')
    .eq('is_read', false)
    .is('deleted_at', null)
  if (error) throw error
  return count ?? 0
}

/** Mark one notification read. Only is_read / read_at are sent —
 *  the trigger blocks changing title/body on a driver's own rows. */
export async function markNotificationRead(id: string): Promise<void> {
  const { error } = await supabase
    .from('notifications')
    .update({ is_read: true, read_at: new Date().toISOString() })
    .eq('id', id)
  if (error) throw error
}

/** Mark all of the driver's unread in-app notifications read. */
export async function markAllNotificationsRead(
  userId: string,
): Promise<void> {
  const { error } = await supabase
    .from('notifications')
    .update({ is_read: true, read_at: new Date().toISOString() })
    .eq('user_id', userId)
    .eq('channel', 'in_app')
    .eq('is_read', false)
  if (error) throw error
}

// ---------------------------------------------------------- availability --

/**
 * Load the driver's single availability row, if one exists.
 * Availability is driver-facing ONLY: it tells dispatch when the
 * driver is free to be offered work. It NEVER triggers automatic
 * assignment — assignments are created manually by dispatch
 * (Stage 5+), never by matching or broadcasting.
 */
export async function loadAvailability(
  driverId: string,
): Promise<DriverAvailabilityRow | null> {
  const { data, error } = await supabase
    .from('driver_availability')
    .select('*')
    .eq('driver_id', driverId)
    .maybeSingle()
  if (error) throw error
  return data
}

/** Save the driver's availability (upsert on the unique driver_id). */
export async function saveAvailability(
  driverId: string,
  input: {
    is_online: boolean
    available_from: string | null
    available_until: string | null
    service_area: string | null
  },
): Promise<DriverAvailabilityRow> {
  const { data, error } = await supabase
    .from('driver_availability')
    .upsert({ driver_id: driverId, ...input }, { onConflict: 'driver_id' })
    .select()
    .single()
  if (error) throw error
  return data
}

/** Persist the TOGGLE NOW / online toggle. */
export async function setOnlineStatus(
  driverId: string,
  isOnline: boolean,
): Promise<void> {
  const { error } = await supabase
    .from('driver_availability')
    .upsert(
      { driver_id: driverId, is_online: isOnline },
      { onConflict: 'driver_id' },
    )
  if (error) throw error
}

// -------------------------------------------------------------- support --

export interface TicketWithMessages {
  ticket: SupportTicketRow
  messages: SupportMessageRow[]
}

export async function loadSupportTickets(
  driverId: string,
): Promise<TicketWithMessages[]> {
  const { data: tickets, error } = await supabase
    .from('support_tickets')
    .select('*')
    .eq('driver_id', driverId)
    .is('deleted_at', null)
    .order('updated_at', { ascending: false })
  if (error) throw error
  if (!tickets || tickets.length === 0) return []

  const { data: messages, error: msgError } = await supabase
    .from('support_messages')
    .select('*')
    .in(
      'ticket_id',
      tickets.map((t) => t.id),
    )
    .order('created_at', { ascending: true })
  if (msgError) throw msgError

  const msgByTicket = new Map<string, SupportMessageRow[]>()
  for (const msg of messages ?? []) {
    const list = msgByTicket.get(msg.ticket_id) ?? []
    list.push(msg)
    msgByTicket.set(msg.ticket_id, list)
  }
  return tickets.map((ticket) => ({
    ticket,
    messages: msgByTicket.get(ticket.id) ?? [],
  }))
}

/**
 * Create a support ticket with its first message. The schema has no
 * delivery link on support_tickets, so a delivery-linked problem is
 * recorded by putting the delivery reference number in the subject
 * (see reportAssignmentProblem below).
 *
 * Note: the schema has no support-attachment storage, so tickets
 * cannot carry file attachments yet — that needs a bucket/table in a
 * later stage (see docs/BACKEND.md). The message body is where the
 * driver describes the problem in detail.
 */
export async function createSupportTicket(
  driverId: string,
  userId: string,
  input: { subject: string; category: string; body: string },
): Promise<SupportTicketRow> {
  const { data: ticket, error } = await supabase
    .from('support_tickets')
    .insert({
      driver_id: driverId,
      subject: input.subject.trim(),
      category: input.category,
      status: 'open',
    })
    .select()
    .single()
  if (error) throw error

  const { error: msgError } = await supabase
    .from('support_messages')
    .insert({
      ticket_id: ticket.id,
      sender_id: userId,
      body: input.body.trim(),
    })
  if (msgError) throw msgError
  return ticket
}

/**
 * Report a problem on an assignment. The ticket is linked to the
 * delivery by its reference number in the subject, because
 * support_tickets has no delivery column. The driver writes the
 * problem in the first message.
 */
export async function reportAssignmentProblem(
  driverId: string,
  userId: string,
  deliveryReference: string,
  problem: string,
): Promise<SupportTicketRow> {
  return createSupportTicket(driverId, userId, {
    subject: `Problem with delivery ${deliveryReference}`,
    category: 'delivery',
    body: problem,
  })
}

/** Reply on the driver's own ticket. sender_id must be the auth user. */
export async function sendSupportMessage(
  ticketId: string,
  userId: string,
  body: string,
): Promise<SupportMessageRow> {
  const { data, error } = await supabase
    .from('support_messages')
    .insert({ ticket_id: ticketId, sender_id: userId, body: body.trim() })
    .select()
    .single()
  if (error) throw error
  return data
}

// ------------------------------------------------------------- dashboard --

export interface DashboardSummary {
  offeredCount: number
  activeCount: number
  completedCount: number
  openOfferCount: number
  todayEarnings: number
  totalEarnings: number
  availableBalance: number
  /** Payouts currently under review or processing. */
  payoutsInProgressTotal: number
  recentEvents: DeliveryEventRow[]
  recentNotifications: NotificationRow[]
}

/** Everything the dashboard overview needs, from live queries. */
export async function loadDashboardSummary(
  userId: string,
  driverId: string,
): Promise<DashboardSummary> {
  const [assignments, offers, earnings, payouts, notifications] =
    await Promise.all([
      loadAssignments(driverId),
      loadOffers(driverId),
      loadEarnings(driverId),
      loadPayouts(driverId),
      loadNotifications(userId),
    ])

  const offeredCount = assignments.filter(
    (a) => a.assignment.status === 'offered',
  ).length
  const activeCount = assignments.filter(
    (a) =>
      a.assignment.status === 'accepted' &&
      stepIndexForEvent(a.latestEvent) !== -2 &&
      a.latestEvent?.status_after !== 'delivered',
  ).length
  const completedCount = assignments.filter(
    (a) =>
      a.assignment.status === 'completed' ||
      a.latestEvent?.status_after === 'delivered',
  ).length

  const openOfferCount = offers.filter((o) => !o.response).length

  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const todayEarnings = earnings.rows
    .filter((r) => new Date(r.created_at) >= today)
    .reduce((s, r) => s + r.amount, 0)

  const payoutsInProgressTotal = payouts
    .filter((p) => ['under_review', 'processing'].includes(p.payout.status))
    .reduce((s, p) => s + p.payout.amount, 0)

  const recentEvents = assignments
    .flatMap((a) => a.events)
    .sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at))
    .slice(0, 5)

  return {
    offeredCount,
    activeCount,
    completedCount,
    openOfferCount,
    todayEarnings,
    totalEarnings: earnings.total,
    availableBalance: earnings.available,
    payoutsInProgressTotal,
    recentEvents,
    recentNotifications: notifications.slice(0, 5),
  }
}

// --------------------------------------------------------------- vehicles --

export async function loadVehicles(
  driverId: string,
): Promise<DriverVehicleRow[]> {
  const { data, error } = await supabase
    .from('driver_vehicles')
    .select('*')
    .eq('driver_id', driverId)
    .order('is_primary', { ascending: false })
    .order('created_at', { ascending: true })
  if (error) throw error
  return data ?? []
}

/** Add a vehicle for the driver. */
export async function addVehicle(
  driverId: string,
  input: {
    vehicle_type: string
    make: string
    model: string
    year: number
    colour: string
    licence_plate: string
    is_primary: boolean
  },
): Promise<DriverVehicleRow> {
  if (input.is_primary) {
    // Only one primary vehicle: clear the flag on the others first.
    await supabase
      .from('driver_vehicles')
      .update({ is_primary: false })
      .eq('driver_id', driverId)
      .eq('is_primary', true)
  }
  const { data, error } = await supabase
    .from('driver_vehicles')
    .insert({ driver_id: driverId, is_active: true, ...input })
    .select()
    .single()
  if (error) throw error
  return data
}

/** Update one of the driver's own vehicles. */
export async function updateVehicle(
  vehicleId: string,
  driverId: string,
  input: {
    vehicle_type: string
    make: string
    model: string
    year: number
    colour: string
    licence_plate: string
    is_primary: boolean
    is_active: boolean
  },
): Promise<void> {
  if (input.is_primary) {
    await supabase
      .from('driver_vehicles')
      .update({ is_primary: false })
      .eq('driver_id', driverId)
      .eq('is_primary', true)
      .neq('id', vehicleId)
  }
  const { error } = await supabase
    .from('driver_vehicles')
    .update(input)
    .eq('id', vehicleId)
  if (error) throw error
}
