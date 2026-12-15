// Stage 8 data layer — Tracking and proof of delivery.
//
// Admin-side tracking ONLY: the delivery event record, proof viewing
// and auditable corrections. There is NO live GPS / driver position
// here — location tracking is a future phase (brief section 6), and
// drivers do not record location. Coordinates on an event row
// (latitude / longitude) are shown as plain numbers only, never on a
// map. The maps that do exist — pickup and destination pins on the
// tracking detail and delivery detail pages — come from
// src/components/MapView.tsx (Leaflet + OpenStreetMap, addresses
// geocoded client-side), not from any live position.
//
// Schema facts this module builds against (migration 0001, RLS 0002
// — see docs/BACKEND.md):
//
// * delivery_events is append-only — NO UPDATE or DELETE policy for
//   anyone. A correction is therefore a NEW event row
//   (is_correction = true, corrects_event_id = the original event,
//   correction_reason, corrected_by) — the original row is never
//   touched.
// * proof_of_delivery is append-only too; admins may SELECT all proof
//   rows. Proof rows carry NO step column — the step shown for a
//   proof is derived from the nearest preceding delivery event by
//   time (event_type 'picked_up' → "Pickup proof", 'delivered' →
//   "Delivery proof", anything else → plain "Proof").
// * Driver progress events use event_type = the status string
//   (driverData.ts logDeliveryEvent).
// * tracking.manage is UI / data-layer only — no RLS policy
//   references it. Corrections check it via requirePermission()
//   FIRST and refuse in plain language when the caller lacks it
//   (Stage 5 pattern). Viewing the tracking list / timeline needs no
//   permission — every admin can read them.

import { supabase } from './supabase'
import type { Json } from './database.types'
import type {
  DeliveryEventRow,
  DeliveryRow,
  DeliveryStatus,
  ProfileRow,
  ProofOfDeliveryRow,
} from './database.types'
import {
  auditFailedError,
  currentAdminId,
  displayName,
  loadProfilesById,
  requirePermission,
  writeAudit,
} from './adminData'
import { createProofViewUrl } from './driverData'

// ------------------------------------------------------------- statuses ----

/** Delivery statuses shown on the tracking list as "in progress". */
export const IN_PROGRESS_STATUSES: DeliveryStatus[] = [
  'assigned',
  'accepted',
  'en_route_to_pickup',
  'arrived_at_pickup',
  'picked_up',
  'in_transit',
  'arrived_at_destination',
]

/** Recently finished statuses shown under the in-progress list. */
export const RECENTLY_FINISHED_STATUSES: DeliveryStatus[] = [
  'delivered',
  'failed',
]

/** Every status the tracking list can show. */
export const TRACKED_STATUSES: DeliveryStatus[] = [
  ...IN_PROGRESS_STATUSES,
  ...RECENTLY_FINISHED_STATUSES,
]

/** True when the delivery is still in progress (not finished). */
export function isInProgress(status: DeliveryStatus): boolean {
  return IN_PROGRESS_STATUSES.includes(status)
}

/** Human-readable label for an event type. Driver progress events
 *  use the status string as the event type; anything else is shown
 *  as-is with underscores turned into spaces. */
export function eventTypeLabel(eventType: string): string {
  return eventType.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

// ------------------------------------------------------------ proof step ---

/**
 * Derive the step label for one proof row from the nearest preceding
 * delivery event by time. 'picked_up' → "Pickup proof", 'delivered'
 * → "Delivery proof"; any other preceding event, or no preceding
 * event at all, is labelled plainly as "Proof" — a step is never
 * invented that the record cannot support.
 */
export function proofStepLabel(
  proof: ProofOfDeliveryRow,
  events: DeliveryEventRow[],
): string {
  const submitted = new Date(proof.submitted_at).getTime()
  const preceding = events
    .filter((e) => new Date(e.created_at).getTime() <= submitted)
    .sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at))[0]
  if (!preceding) return 'Proof'
  if (preceding.event_type === 'picked_up') return 'Pickup proof'
  if (preceding.event_type === 'delivered') return 'Delivery proof'
  return 'Proof'
}

export type ProofStatus = 'uploaded' | 'pending' | 'not_yet_due'

export function proofStatusLabel(status: ProofStatus): string {
  switch (status) {
    case 'uploaded':
      return 'Uploaded'
    case 'pending':
      return 'Pending'
    case 'not_yet_due':
      return 'Not yet due'
  }
}

/**
 * Proof status for one delivery. Uploaded when at least one proof row
 * exists. Pending when the delivery is past pickup (latest event
 * status_after is picked_up or later, or the delivery is delivered /
 * failed) and no proof exists yet. Not yet due before pickup.
 */
export function deriveProofStatus(
  delivery: DeliveryRow,
  latestEvent: DeliveryEventRow | null,
  proofCount: number,
): ProofStatus {
  if (proofCount > 0) return 'uploaded'
  const pastPickup =
    delivery.status === 'delivered' ||
    delivery.status === 'failed' ||
    (latestEvent?.status_after
      ? [
          'picked_up',
          'in_transit',
          'arrived_at_destination',
          'delivered',
          'failed',
        ].includes(latestEvent.status_after)
      : false)
  return pastPickup ? 'pending' : 'not_yet_due'
}

// -------------------------------------------------------------- list -------

export interface TrackingListItem {
  delivery: DeliveryRow
  /** Name of the driver on the newest assignment, or null. */
  driverName: string | null
  /** The newest delivery event, or null when nothing is logged yet. */
  latestEvent: DeliveryEventRow | null
  proofStatus: ProofStatus
  proofCount: number
}

export interface TrackingListFilter {
  /** 'all' or one DeliveryStatus; default 'all'. */
  status?: string
  /** Free text matched against reference, addresses and driver name. */
  search?: string
  /** Delivery created date (YYYY-MM-DD). */
  date?: string
}

/**
 * The tracking list: deliveries currently in progress plus recently
 * delivered / failed ones, newest first. The first 100 matching
 * deliveries are returned — the page says so when the list is cut
 * short. Search, status and date filtering are applied client-side
 * on the loaded page, same pattern as listDeliveries / listDrivers.
 *
 * The status filter is applied client-side, not in the query: the
 * server-side .in('status', ...) filter disagreed with the
 * unfiltered Deliveries list in live testing (Stage 12 retest:
 * assigned / in-transit deliveries visible on Deliveries were
 * missing from Tracking), so this list loads exactly the way
 * listDeliveries does and filters here.
 */
export async function listTracking(
  filter: TrackingListFilter = {},
): Promise<TrackingListItem[]> {
  const { data, error } = await supabase
    .from('deliveries')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200)
  if (error) throw error
  const deliveries = (data ?? [])
    .filter((d) => TRACKED_STATUSES.includes(d.status))
    .slice(0, 100)

  let items: TrackingListItem[] = []
  if (deliveries.length > 0) {
    const deliveryIds = deliveries.map((d) => d.id)
    const [
      { data: assignments, error: assignmentsError },
      { data: events, error: eventsError },
      { data: proofs, error: proofsError },
    ] = await Promise.all([
      supabase
        .from('delivery_assignments')
        .select('*')
        .in('delivery_id', deliveryIds)
        .order('assigned_at', { ascending: false }),
      supabase
        .from('delivery_events')
        .select('*')
        .in('delivery_id', deliveryIds)
        .order('created_at', { ascending: false }),
      supabase
        .from('proof_of_delivery')
        .select('*')
        .in('delivery_id', deliveryIds),
    ])
    if (assignmentsError) throw assignmentsError
    if (eventsError) throw eventsError
    if (proofsError) throw proofsError

    // Newest assignment per delivery decides the driver shown.
    const latestAssignmentByDelivery = new Map<string, string>()
    for (const assignment of assignments ?? []) {
      if (!latestAssignmentByDelivery.has(assignment.delivery_id)) {
        latestAssignmentByDelivery.set(
          assignment.delivery_id,
          assignment.driver_id,
        )
      }
    }
    const driverIds = [
      ...new Set(latestAssignmentByDelivery.values()),
    ]
    let driverNameByProfileId = new Map<string, string>()
    if (driverIds.length > 0) {
      const { data: driverRows } = await supabase
        .from('driver_profiles')
        .select('*')
        .in('id', driverIds)
      const accounts = await loadProfilesById(
        (driverRows ?? []).map((d) => d.user_id),
      )
      driverNameByProfileId = new Map(
        (driverRows ?? []).map((d) => [
          d.id,
          displayName(accounts.get(d.user_id), 'Unknown driver'),
        ]),
      )
    }

    const eventsByDelivery = new Map<string, DeliveryEventRow[]>()
    for (const event of events ?? []) {
      const list = eventsByDelivery.get(event.delivery_id) ?? []
      list.push(event)
      eventsByDelivery.set(event.delivery_id, list)
    }
    const proofCountByDelivery = new Map<string, number>()
    for (const proof of proofs ?? []) {
      proofCountByDelivery.set(
        proof.delivery_id,
        (proofCountByDelivery.get(proof.delivery_id) ?? 0) + 1,
      )
    }

    items = deliveries.map((delivery) => {
      // Events arrive newest first; the first is the latest.
      const deliveryEvents = eventsByDelivery.get(delivery.id) ?? []
      const latestEvent = deliveryEvents[0] ?? null
      const proofCount = proofCountByDelivery.get(delivery.id) ?? 0
      const driverProfileId = latestAssignmentByDelivery.get(delivery.id)
      return {
        delivery,
        driverName: driverProfileId
          ? (driverNameByProfileId.get(driverProfileId) ?? 'Unknown driver')
          : null,
        latestEvent,
        proofStatus: deriveProofStatus(delivery, latestEvent, proofCount),
        proofCount,
      }
    })
  }

  const search = filter.search?.trim().toLowerCase()
  if (search) {
    items = items.filter((item) => {
      const d = item.delivery
      const haystack = [
        d.reference_number,
        d.pickup_address,
        d.destination_address,
        d.pickup_contact_name ?? '',
        d.destination_contact_name ?? '',
        item.driverName ?? '',
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(search)
    })
  }
  if (filter.status && filter.status !== 'all') {
    items = items.filter((item) => item.delivery.status === filter.status)
  }
  if (filter.date) {
    items = items.filter(
      (item) => item.delivery.created_at.slice(0, 10) === filter.date,
    )
  }
  return items
}

// ------------------------------------------------------------ timeline -----

export interface TimelineEvent {
  event: DeliveryEventRow
  /** Who recorded the event: the driver, or the admin (corrections). */
  recordedByName: string
  /** True when a correction row points at this event. */
  hasCorrection: boolean
}

export interface ProofWithStep {
  proof: ProofOfDeliveryRow
  uploadedByName: string
  stepLabel: string
}

export interface DeliveryTimeline {
  delivery: DeliveryRow
  /** All events, oldest first — the full history in order. */
  events: TimelineEvent[]
  /** Correction rows, newest first, for the correction section. */
  corrections: TimelineEvent[]
  proofs: ProofWithStep[]
}

/**
 * One delivery's full tracking record: the delivery row, every
 * delivery event in chronological order (with who recorded it and
 * whether it has a correction), and every proof row with its derived
 * step label. Read-only — nothing here edits or deletes an event.
 */
export async function loadDeliveryTimeline(
  deliveryId: string,
): Promise<DeliveryTimeline> {
  const { data: delivery, error } = await supabase
    .from('deliveries')
    .select('*')
    .eq('id', deliveryId)
    .single()
  if (error) throw error

  const [
    { data: events, error: eventsError },
    { data: proofs, error: proofsError },
  ] = await Promise.all([
    supabase
      .from('delivery_events')
      .select('*')
      .eq('delivery_id', deliveryId)
      .order('created_at', { ascending: true }),
    supabase
      .from('proof_of_delivery')
      .select('*')
      .eq('delivery_id', deliveryId)
      .order('submitted_at', { ascending: false }),
  ])
  if (eventsError) throw eventsError
  if (proofsError) throw proofsError

  const eventList = events ?? []
  const proofList = proofs ?? []

  // Who recorded each event: corrections carry corrected_by (an
  // admin); other events carry driver_id (a driver_profiles row).
  const correctionAdminIds = eventList
    .map((e) => e.corrected_by)
    .filter((id): id is string => Boolean(id))
  const driverProfileIds = [
    ...eventList
      .map((e) => e.driver_id)
      .filter((id): id is string => Boolean(id)),
    ...proofList.map((p) => p.driver_id),
  ]
  let driverUserIdByProfileId = new Map<string, string>()
  if (driverProfileIds.length > 0) {
    const { data: driverRows } = await supabase
      .from('driver_profiles')
      .select('*')
      .in('id', [...new Set(driverProfileIds)])
    driverUserIdByProfileId = new Map(
      (driverRows ?? []).map((d) => [d.id, d.user_id]),
    )
  }
  const accounts = await loadProfilesById([
    ...correctionAdminIds,
    ...[...driverUserIdByProfileId.values()],
  ])

  const correctedIds = new Set(
    eventList
      .filter((e) => e.is_correction && e.corrects_event_id)
      .map((e) => e.corrects_event_id as string),
  )

  function recordedBy(event: DeliveryEventRow): string {
    if (event.is_correction && event.corrected_by) {
      const account = accounts.get(event.corrected_by)
      return account ? displayName(account, 'Unknown') : 'Unknown'
    }
    if (event.driver_id) {
      const userId = driverUserIdByProfileId.get(event.driver_id)
      const account = userId ? accounts.get(userId) : undefined
      return account ? displayName(account, 'Unknown driver') : 'Unknown driver'
    }
    return 'Unknown'
  }

  const timelineEvents: TimelineEvent[] = eventList.map((event) => ({
    event,
    recordedByName: recordedBy(event),
    hasCorrection: correctedIds.has(event.id),
  }))

  return {
    delivery,
    events: timelineEvents,
    corrections: timelineEvents.filter((t) => t.event.is_correction),
    proofs: proofList.map((proof) => {
      const userId = driverUserIdByProfileId.get(proof.driver_id)
      const account = userId ? accounts.get(userId) : undefined
      return {
        proof,
        uploadedByName: account
          ? displayName(account, 'Unknown driver')
          : 'Unknown driver',
        stepLabel: proofStepLabel(proof, eventList),
      }
    }),
  }
}

// ---------------------------------------------------------- corrections ----

export interface CorrectionInput {
  /** The corrected event type (usually a delivery status string). */
  eventType: string
  /** The corrected status after the event. */
  statusAfter: DeliveryStatus
  /** The corrected note (blank = no note). */
  note: string
  /** Why the record is being corrected (required). */
  reason: string
}

/**
 * Correct one delivery event. The correction is a NEW
 * delivery_events row — the original row is NEVER updated or
 * deleted (delivery_events is append-only in RLS). The new row
 * carries is_correction = true, corrects_event_id, the admin-entered
 * correction_reason and corrected_by = the signed-in admin.
 *
 * SCOPE LIMITS — a correction fixes the event record only:
 * - It does NOT move deliveries.status. A delivery whose status
 *   needs to change is moved from Delivery Management (Stage 6).
 * - It cannot fix the event's timestamp: created_at is set by the
 *   server when the row is written, and the correction row carries
 *   its own new timestamp. The original event keeps its own time.
 * - It can fix the event type, the status after, and the note.
 *
 * Requires tracking.manage (checked first, plain-language refusal).
 * One audit row (tracking.correct, target delivery_events, target id
 * = the new correction row); if the audit write fails after the
 * correction insert, this throws the "saved but NOT recorded" error.
 */
export async function createCorrection(
  originalEventId: string,
  input: CorrectionInput,
): Promise<DeliveryEventRow> {
  const trimmedReason = input.reason.trim()
  if (!trimmedReason) {
    throw new Error('A reason is required to correct a tracking record.')
  }
  if (!input.eventType.trim()) {
    throw new Error('Choose the corrected event type.')
  }
  if (!input.statusAfter) {
    throw new Error('Choose the corrected status.')
  }

  await requirePermission('tracking.manage')
  const adminId = await currentAdminId()

  const { data: original, error } = await supabase
    .from('delivery_events')
    .select('*')
    .eq('id', originalEventId)
    .single()
  if (error) throw error
  if (original.is_correction) {
    throw new Error(
      'A correction row cannot be corrected. Correct the original event instead — a new correction will replace it in the timeline.',
    )
  }

  const { data: created, error: insertError } = await supabase
    .from('delivery_events')
    .insert({
      delivery_id: original.delivery_id,
      assignment_id: original.assignment_id,
      driver_id: original.driver_id,
      event_type: input.eventType.trim(),
      status_after: input.statusAfter,
      note: input.note.trim() || null,
      is_correction: true,
      corrects_event_id: original.id,
      correction_reason: trimmedReason,
      corrected_by: adminId,
    })
    .select()
    .single()
  if (insertError) throw insertError

  try {
    await writeAudit(
      'tracking.correct',
      'delivery_events',
      created.id,
      {
        event_type: original.event_type,
        status_after: original.status_after,
        note: original.note,
      } satisfies Record<string, Json>,
      {
        event_type: created.event_type,
        status_after: created.status_after,
        note: created.note,
        corrects_event_id: original.id,
      } satisfies Record<string, Json>,
      trimmedReason,
    )
  } catch {
    throw auditFailedError()
  }
  return created
}

// ------------------------------------------------------------ proof view ---

/** Re-export of the Stage 4 helper: a fresh 60-second signed URL
 *  for one proof photo, generated on demand. Never store or render a
 *  permanent URL. */
export { createProofViewUrl }
