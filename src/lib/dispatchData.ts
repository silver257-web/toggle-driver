// Stage 7 data layer — manual dispatch ONLY.
//
// An admin picks ONE approved driver for a delivery and confirms.
// There is no automatic matching, no ranking, no broadcasting and no
// auto-assignment anywhere in this module: the eligible-driver list is
// alphabetical, nothing is pre-selected, and every assignment needs an
// explicit human confirm on the Dispatch page.
//
// Schema facts this module builds against (migrations 0002_rls.sql
// and 0004_functions.sql — see docs/BACKEND.md):
//
// * deliveries.status IS synced automatically, in two places:
//   migration 0006 syncs it from assignment changes (a driver
//   accepting moves assigned → accepted; declining moves it back
//   to awaiting_assignment; a new offer moves awaiting_assignment
//   → assigned), and migration 0013 (Stage 12 fix) syncs it from
//   driver progress events, so a delivery steps through to
//   'delivered'. The ASSIGNMENT row is still the live source of
//   truth for driver responses — the queue sections below are
//   derived from the latest assignment status, not from
//   deliveries.status.
// * delivery_assignments INSERT requires has_permission('dispatch.assign');
//   admin UPDATE on delivery_assignments requires dispatch.assign;
//   drivers may only update their own assignment to accepted/declined
//   (guard_assignment_response blocks any other change by a driver;
//   admins bypass it).
// * deliveries UPDATE requires has_permission('deliveries.manage').
//   Roles seeded in Stage 5: super_admin and operations_manager have
//   BOTH dispatch.assign and deliveries.manage; dispatch_manager has
//   dispatch.assign only. assignDelivery() / reassignDelivery() check
//   BOTH permissions first and refuse in plain language naming the
//   missing one, so a pure Dispatch Manager cannot assign — see
//   docs/BACKEND.md ("Stage 7 permission note").
// * notifications INSERT requires is_admin() (any admin).
// * The status transitions the database allows today (0004 trigger):
//   pending → awaiting_assignment/cancelled; awaiting_assignment →
//   assigned/cancelled; assigned → accepted/cancelled. There is NO
//   path back: assigned → awaiting_assignment and accepted → assigned
//   are both forbidden until proposed migration 0006 is applied (see
//   supabase/migrations/0006_dispatch_status_sync.sql — PROPOSED,
//   NOT APPLIED). The client code in this module works fully without
//   it: a declined offer leaves the delivery at 'assigned' and the
//   queue shows it as "Declined — needs a new driver" in the UI sense;
//   the declined assignment row is kept, never deleted.

import { supabase } from './supabase'
import type {
  DeliveryAssignmentRow,
  DeliveryRow,
  DeliveryStatus,
  DriverAvailabilityRow,
  DriverProfileRow,
  DriverVehicleRow,
  ProfileRow,
} from './database.types'
import {
  auditFailedError,
  currentAdminId,
  deliveryStatusLabel,
  displayName,
  loadProfilesById,
  requirePermission,
  writeAudit,
} from './adminData'
import type { DeliveryAssignmentWithDriver } from './deliveryData'
import {
  sendNotificationEmail,
  type EmailRecipient,
  type EmailSendResult,
} from './emailNotifications'
import { money } from './format'

/** Plain-language label for an assignment status. */
export function assignmentStatusLabel(status: string): string {
  return status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

/** Human-readable vehicle line, e.g. "Car — Toyota Corolla 2021". */
export function vehicleLabel(vehicle: DriverVehicleRow | null): string {
  if (!vehicle) return 'No vehicle on file'
  const makeModel = [vehicle.make, vehicle.model].filter(Boolean).join(' ')
  const parts = [vehicle.vehicle_type]
  if (makeModel) parts.push(makeModel)
  if (vehicle.year) parts.push(String(vehicle.year))
  if (vehicle.licence_plate) parts.push(`(${vehicle.licence_plate})`)
  return parts.join(' — ')
}

// ------------------------------------------------------------- queue -------

export type QueueSection = 'waiting' | 'awaiting_response' | 'accepted'

export interface QueueItem {
  delivery: DeliveryRow
  itemCount: number
  /** The newest live assignment (offered / accepted / declined), if any. */
  latestAssignment: DeliveryAssignmentWithDriver | null
  section: QueueSection
  /** True when the latest assignment was declined by the driver. */
  declined: boolean
}

export interface DispatchQueueFilter {
  /** 'all' or one QueueSection; default 'all'. */
  section?: string
  /** 'all' or one priority; default 'all'. */
  priority?: string
  /** Free text matched against reference, addresses, contact names. */
  search?: string
}

/**
 * The newest assignment that still decides the delivery's state:
 * the newest row with status offered / accepted / declined. Older
 * 'reassigned' rows are history — the new offered row that replaced
 * them is always newer, so it wins. Returns null when the delivery
 * has no live assignment (never assigned, or only superseded rows).
 */
function effectiveLatest(
  assignments: DeliveryAssignmentRow[],
): DeliveryAssignmentRow | null {
  const sorted = [...assignments].sort((a, b) =>
    b.assigned_at.localeCompare(a.assigned_at),
  )
  return (
    sorted.find((a) =>
      ['offered', 'accepted', 'declined'].includes(a.status),
    ) ?? null
  )
}

/**
 * The dispatch queue: every non-terminal delivery, split into three
 * sections derived from delivery status + latest assignment status.
 * Delivered / failed / cancelled deliveries are not in the queue.
 * Search, section and priority filtering are applied client-side on
 * the loaded page, same pattern as listDeliveries / listDrivers.
 */
export async function loadDispatchQueue(
  filter: DispatchQueueFilter = {},
): Promise<QueueItem[]> {
  const { data, error } = await supabase
    .from('deliveries')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200)
  if (error) throw error
  const active = (data ?? []).filter(
    (d) => !['delivered', 'failed', 'cancelled'].includes(d.status),
  )
  if (active.length === 0) return []

  const [{ data: items, error: itemsError }, { data: assignments, error: assignmentsError }] =
    await Promise.all([
      supabase
        .from('delivery_items')
        .select('delivery_id')
        .in(
          'delivery_id',
          active.map((d) => d.id),
        ),
      supabase
        .from('delivery_assignments')
        .select('*')
        .in(
          'delivery_id',
          active.map((d) => d.id),
        )
        .order('assigned_at', { ascending: false }),
    ])
  if (itemsError) throw itemsError
  if (assignmentsError) throw assignmentsError

  const counts = new Map<string, number>()
  for (const item of items ?? []) {
    counts.set(item.delivery_id, (counts.get(item.delivery_id) ?? 0) + 1)
  }
  const assignmentsByDelivery = new Map<string, DeliveryAssignmentRow[]>()
  for (const assignment of assignments ?? []) {
    const list = assignmentsByDelivery.get(assignment.delivery_id) ?? []
    list.push(assignment)
    assignmentsByDelivery.set(assignment.delivery_id, list)
  }

  const driverIds = [
    ...new Set((assignments ?? []).map((a) => a.driver_id)),
  ]
  let driversById = new Map<string, DriverProfileRow>()
  let accountsByUserId = new Map<string, ProfileRow>()
  if (driverIds.length > 0) {
    const { data: driverRows, error: driversError } = await supabase
      .from('driver_profiles')
      .select('*')
      .in('id', driverIds)
    if (driversError) throw driversError
    driversById = new Map(
      (driverRows ?? []).map((d) => [d.id, d]),
    )
    accountsByUserId = await loadProfilesById(
      (driverRows ?? []).map((d) => d.user_id),
    )
  }

  let result: QueueItem[] = []
  for (const delivery of active) {
    const rows = assignmentsByDelivery.get(delivery.id) ?? []
    const latest = effectiveLatest(rows)
    let latestWithDriver: DeliveryAssignmentWithDriver | null = null
    if (latest) {
      const driver = driversById.get(latest.driver_id)
      const account = driver
        ? accountsByUserId.get(driver.user_id)
        : undefined
      latestWithDriver = {
        assignment: latest,
        driverName: account
          ? displayName(account, 'Unknown driver')
          : 'Unknown driver',
        driverEmail: account?.email ?? null,
      }
    }

    let section: QueueSection | null = null
    let declined = false
    if (!latest) {
      // Never assigned (or only superseded rows): waiting when the
      // delivery is still at the start of the workflow.
      if (['pending', 'awaiting_assignment'].includes(delivery.status)) {
        section = 'waiting'
      }
    } else if (latest.status === 'offered') {
      section = 'awaiting_response'
    } else if (latest.status === 'accepted') {
      section = 'accepted'
    } else if (latest.status === 'declined') {
      // A declined offer returns the delivery to the queue in the UI
      // sense — the delivery row stays 'assigned' until migration
      // 0006 is applied, and the declined row is kept as history.
      section = 'waiting'
      declined = true
    }
    if (!section) continue
    result.push({
      delivery,
      itemCount: counts.get(delivery.id) ?? 0,
      latestAssignment: latestWithDriver,
      section,
      declined,
    })
  }

  const search = filter.search?.trim().toLowerCase()
  if (search) {
    result = result.filter((item) => {
      const d = item.delivery
      const haystack = [
        d.reference_number,
        d.pickup_address,
        d.destination_address,
        d.pickup_contact_name ?? '',
        d.destination_contact_name ?? '',
        item.latestAssignment?.driverName ?? '',
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(search)
    })
  }
  if (filter.section && filter.section !== 'all') {
    result = result.filter((item) => item.section === filter.section)
  }
  if (filter.priority && filter.priority !== 'all') {
    result = result.filter(
      (item) => item.delivery.priority === filter.priority,
    )
  }
  return result
}

// --------------------------------------------------- eligible drivers ------

export interface EligibleDriver {
  driver: DriverProfileRow
  account: ProfileRow | null
  primaryVehicle: DriverVehicleRow | null
  availability: DriverAvailabilityRow | null
  /** Currently live assignments: offered or accepted. View-only load signal. */
  activeAssignmentCount: number
}

/**
 * Drivers eligible for a manual assignment: driver_profiles with
 * status 'approved' ONLY. For each driver: name, primary vehicle,
 * service area and current availability (view-only), plus a count of
 * their currently active assignments (offered / accepted) so the
 * admin can judge load. Listed alphabetically by name — that is a
 * neutral presentation order, not a ranking; nothing is pre-selected
 * and no driver is recommended.
 */
export async function loadEligibleDrivers(): Promise<EligibleDriver[]> {
  const { data, error } = await supabase
    .from('driver_profiles')
    .select('*')
    .eq('status', 'approved')
    .order('created_at', { ascending: false })
    .limit(200)
  if (error) throw error
  const drivers = data ?? []
  if (drivers.length === 0) return []

  const driverIds = drivers.map((d) => d.id)
  const [
    { data: vehicles, error: vehiclesError },
    { data: availability, error: availabilityError },
    { data: assignments, error: assignmentsError },
  ] = await Promise.all([
    supabase
      .from('driver_vehicles')
      .select('*')
      .in('driver_id', driverIds)
      .order('is_primary', { ascending: false }),
    supabase
      .from('driver_availability')
      .select('*')
      .in('driver_id', driverIds),
    supabase
      .from('delivery_assignments')
      .select('driver_id')
      .in('driver_id', driverIds)
      .in('status', ['offered', 'accepted']),
  ])
  if (vehiclesError) throw vehiclesError
  if (availabilityError) throw availabilityError
  if (assignmentsError) throw assignmentsError

  const accounts = await loadProfilesById(drivers.map((d) => d.user_id))
  const vehicleByDriver = new Map<string, DriverVehicleRow>()
  for (const vehicle of vehicles ?? []) {
    // First row per driver wins — the query orders primary first.
    if (!vehicleByDriver.has(vehicle.driver_id)) {
      vehicleByDriver.set(vehicle.driver_id, vehicle)
    }
  }
  const availabilityByDriver = new Map<string, DriverAvailabilityRow>(
    (availability ?? []).map((a) => [a.driver_id, a]),
  )
  const activeCounts = new Map<string, number>()
  for (const assignment of assignments ?? []) {
    activeCounts.set(
      assignment.driver_id,
      (activeCounts.get(assignment.driver_id) ?? 0) + 1,
    )
  }

  const joined: EligibleDriver[] = drivers.map((driver) => ({
    driver,
    account: accounts.get(driver.user_id) ?? null,
    primaryVehicle: vehicleByDriver.get(driver.id) ?? null,
    availability: availabilityByDriver.get(driver.id) ?? null,
    activeAssignmentCount: activeCounts.get(driver.id) ?? 0,
  }))
  joined.sort((a, b) =>
    displayName(a.account, '')
      .toLowerCase()
      .localeCompare(displayName(b.account, '').toLowerCase()),
  )
  return joined
}

// ------------------------------------------------- assignment history ------

export interface AssignmentHistoryItem {
  assignment: DeliveryAssignmentRow
  driverName: string
  driverEmail: string | null
  assignedByName: string | null
}

/**
 * Every assignment row for one delivery, newest first, with the
 * driver and the admin responsible resolved. History is never
 * deleted or overwritten — a reassignment adds a row and marks the
 * old one 'reassigned'.
 */
export async function loadAssignmentHistory(
  deliveryId: string,
): Promise<AssignmentHistoryItem[]> {
  const { data, error } = await supabase
    .from('delivery_assignments')
    .select('*')
    .eq('delivery_id', deliveryId)
    .order('assigned_at', { ascending: false })
  if (error) throw error
  const rows = data ?? []
  if (rows.length === 0) return []

  const { data: driverRows } = await supabase
    .from('driver_profiles')
    .select('*')
    .in(
      'id',
      rows.map((a) => a.driver_id),
    )
  const driversById = new Map<string, DriverProfileRow>(
    (driverRows ?? []).map((d) => [d.id, d]),
  )
  const accounts = await loadProfilesById([
    ...(driverRows ?? []).map((d) => d.user_id),
    ...rows.map((a) => a.assigned_by).filter((id): id is string => Boolean(id)),
  ])
  return rows.map((assignment) => {
    const driver = driversById.get(assignment.driver_id)
    const account = driver ? accounts.get(driver.user_id) : undefined
    const adminAccount = assignment.assigned_by
      ? accounts.get(assignment.assigned_by)
      : undefined
    return {
      assignment,
      driverName: account
        ? displayName(account, 'Unknown driver')
        : 'Unknown driver',
      driverEmail: account?.email ?? null,
      assignedByName: adminAccount
        ? displayName(adminAccount, 'Unknown')
        : null,
    }
  })
}

// ----------------------------------------------------------- notify --------

/**
 * Insert one in-app notification for a driver. Throws a
 * plain-language error naming the delivery when the insert fails —
 * callers must never silently skip a failed notification.
 */
async function notifyDriver(
  driverUserId: string,
  title: string,
  body: string,
  deliveryId: string,
): Promise<void> {
  const { error } = await supabase.from('notifications').insert({
    user_id: driverUserId,
    title,
    body,
    channel: 'in_app',
    related_delivery_id: deliveryId,
  })
  if (error) {
    throw new Error(
      'The notification could not be sent in the system. Tell the driver directly.',
    )
  }
}

/**
 * Email recipients for a list of Auth user ids, from profiles.email
 * (the source for driver emails). Drivers without an email on file
 * are left out — their in-app row is still saved.
 */
async function emailRecipientsForUserIds(
  userIds: string[],
): Promise<EmailRecipient[]> {
  if (userIds.length === 0) return []
  const accounts = await loadProfilesById(userIds)
  return [...accounts.values()]
    .filter((account) => Boolean(account.email))
    .map((account) => {
      const name = displayName(account, '')
      return name ? { email: account.email, name } : { email: account.email }
    })
}

/**
 * Best-effort email copy after an in-app notification is saved.
 * Never throws and never fails the assignment — a lookup or send
 * failure comes back as a 'failed' result for the UI to report
 * plainly. Same pattern as sendEmailCopy() in offersData.ts.
 */
async function sendEmailCopy(
  userIds: string[],
  title: string,
  body: string | null,
): Promise<EmailSendResult> {
  try {
    return await sendNotificationEmail(
      await emailRecipientsForUserIds(userIds),
      title,
      body,
    )
  } catch {
    return {
      status: 'failed',
      sent: 0,
      failed: [],
      message: 'Email could not be sent right now.',
    }
  }
}

// ------------------------------------------------------------- assign ------

/**
 * Manually assign one delivery to one approved driver.
 *
 * Requires BOTH dispatch.assign (the assignment insert) AND
 * deliveries.manage (the delivery status move). A role with only one
 * of them is refused in plain language naming the missing permission
 * before anything is touched.
 *
 * Steps: insert the assignment row (status 'offered'), move the
 * delivery status (pending → awaiting_assignment → assigned, or
 * awaiting_assignment → assigned; already 'assigned' after a decline
 * needs no move), notify the driver in-app, write one audit row
 * ('dispatch.assign'), then send the driver an email copy of the
 * same notification (best-effort — see sendEmailCopy). The email
 * never fails the assignment: the returned `email` result says what
 * happened to the copy, and the caller reports it plainly. If the
 * assignment insert fails, nothing else happened and the delivery
 * stays in the queue. If a later step fails, the error says exactly
 * what did and did not happen — the page reloads to show the true
 * state.
 *
 * One assignment = one notification: notifyDriver() is called
 * exactly once here, and there is no other notification insert in
 * the assign path. Stage 12 (item 20) showed the driver two
 * identical notifications for one delivery — that was two
 * assignments, not one notifying twice: the driver declined, then
 * was offered the same delivery again. A re-offer to the same
 * driver therefore uses distinct "offered again" wording, so the
 * two notifications are distinguishable in the driver's list.
 */
export async function assignDelivery(
  deliveryId: string,
  driverId: string,
  note: string | null,
): Promise<{ assignment: DeliveryAssignmentRow; email: EmailSendResult }> {
  await requirePermission('dispatch.assign')
  await requirePermission('deliveries.manage')

  const { data: delivery, error } = await supabase
    .from('deliveries')
    .select('*')
    .eq('id', deliveryId)
    .single()
  if (error) throw error

  const { data: assignments, error: assignmentsError } = await supabase
    .from('delivery_assignments')
    .select('*')
    .eq('delivery_id', deliveryId)
    .order('assigned_at', { ascending: false })
  if (assignmentsError) throw assignmentsError
  const latest = effectiveLatest(assignments ?? [])

  const assignable =
    delivery.status === 'pending' ||
    delivery.status === 'awaiting_assignment' ||
    (delivery.status === 'assigned' && latest?.status === 'declined')
  if (!assignable) {
    throw new Error(
      `A ${deliveryStatusLabel(delivery.status).toLowerCase()} delivery cannot be assigned from the dispatch queue.`,
    )
  }
  if (latest && ['offered', 'accepted'].includes(latest.status)) {
    throw new Error(
      'This delivery already has a driver. Reassign it instead of assigning it again.',
    )
  }

  const { data: driver, error: driverError } = await supabase
    .from('driver_profiles')
    .select('*')
    .eq('id', driverId)
    .single()
  if (driverError) throw driverError
  if (driver.status !== 'approved') {
    throw new Error('Only an approved driver can be assigned a delivery.')
  }
  const adminId = await currentAdminId()
  const driverAccount = (await loadProfilesById([driver.user_id])).get(
    driver.user_id,
  )
  const driverName = displayName(driverAccount, 'Unknown driver')
  const trimmedNote = note?.trim() || null

  const { data: created, error: insertError } = await supabase
    .from('delivery_assignments')
    .insert({
      delivery_id: deliveryId,
      driver_id: driverId,
      status: 'offered',
      assigned_by: adminId,
      assigned_at: new Date().toISOString(),
      reassignment_reason: null,
      previous_assignment_id: null,
    })
    .select()
    .single()
  if (insertError) {
    throw new Error(
      'The delivery could not be assigned. It stays in the dispatch queue — try again.',
    )
  }

  // Move the delivery status to 'assigned'. A delivery that is still
  // 'pending' goes pending → awaiting_assignment → assigned (both
  // moves are allowed by the 0004 trigger); one that is already
  // 'assigned' after a decline needs no move.
  const moves: DeliveryStatus[] =
    delivery.status === 'pending'
      ? ['awaiting_assignment', 'assigned']
      : delivery.status === 'awaiting_assignment'
        ? ['assigned']
        : []
  for (const nextStatus of moves) {
    const { error: statusError } = await supabase
      .from('deliveries')
      .update({ status: nextStatus })
      .eq('id', deliveryId)
    if (statusError) {
      throw new Error(
        'The driver was assigned, but the delivery status could not be moved to Assigned. The assignment is saved — reload the dispatch queue to see the current state.',
      )
    }
  }

  // One notification per assignment (see the doc comment above). A
  // re-offer to the same driver who just declined gets distinct
  // wording, so it does not look like a duplicate of the first
  // offer's notification. The email copy below carries exactly the
  // same title and body.
  const isReoffer =
    latest?.status === 'declined' && latest.driver_id === driverId
  const notifyTitle = isReoffer
    ? `Delivery offered again: ${delivery.reference_number}`
    : `New delivery assignment: ${delivery.reference_number}`
  const notifyBody = isReoffer
    ? `Delivery ${delivery.reference_number} has been offered to you again. Pick up from ${delivery.pickup_address}. Driver pay: ${money(delivery.driver_compensation)}. Open your assignments to accept or decline.`
    : `You have been offered delivery ${delivery.reference_number}. Pick up from ${delivery.pickup_address}. Driver pay: ${money(delivery.driver_compensation)}. Open your assignments to accept or decline.`
  try {
    await notifyDriver(
      driver.user_id,
      notifyTitle,
      notifyBody,
      deliveryId,
    )
  } catch {
    throw new Error(
      'The driver was assigned but could not be notified in the system. Tell the driver directly about the assignment.',
    )
  }

  try {
    await writeAudit(
      'dispatch.assign',
      'delivery_assignments',
      created.id,
      null,
      {
        reference_number: delivery.reference_number,
        driver_name: driverName,
        driver_compensation: delivery.driver_compensation,
        status: 'offered',
      },
      trimmedNote,
    )
  } catch {
    throw auditFailedError()
  }

  // Email copy of the same notification, after the in-app row and
  // the audit row are saved. Best-effort: a failure here never
  // fails the assignment — the result is returned for the UI to
  // report plainly.
  const email = await sendEmailCopy([driver.user_id], notifyTitle, notifyBody)
  return { assignment: created, email }
}

// ----------------------------------------------------------- reassign ------

/**
 * Reassign a delivery to a different approved driver, with a reason
 * (required). Allowed when the latest assignment is 'offered' or
 * 'accepted' and the delivery is not terminal — including a delivery
 * already in progress (Stage 12 fix, F10): the old refusal pointed
 * at a tracking correction as the remedy, but a correction only
 * fixes the event record and never made reassigning possible. A
 * delivery in progress (accepted through arrived_at_destination)
 * can now be reassigned directly; only delivered / failed /
 * cancelled deliveries refuse, with a plain-language message.
 *
 * History is preserved: the old row is updated to 'reassigned' with
 * the reason, and a NEW row is inserted with status 'offered',
 * previous_assignment_id pointing at the old row and the same reason.
 * Nothing is deleted or overwritten. The new driver and the previous
 * driver are both notified in-app, and each gets an email copy of
 * their notification (best-effort — see sendEmailCopy). The email
 * never fails the reassignment: the returned `email` and
 * `previousEmail` results say what happened to each copy, and the
 * caller reports them plainly. The delivery status stays in its
 * current progress step — it is NOT reset (the 0006 sync trigger
 * only moves a delivery on accept/decline from 'assigned', so an
 * in-progress status is untouched by the new 'offered' row).
 * One audit row ('dispatch.reassign').
 *
 * Requires BOTH dispatch.assign and deliveries.manage, same as
 * assignDelivery, for consistency — the flow touches the delivery's
 * assignment state.
 */
export async function reassignDelivery(
  deliveryId: string,
  newDriverId: string,
  reason: string,
): Promise<{
  assignment: DeliveryAssignmentRow
  email: EmailSendResult
  previousEmail: EmailSendResult
}> {
  const trimmedReason = reason.trim()
  if (!trimmedReason) {
    throw new Error('A reason is required to reassign a delivery.')
  }
  await requirePermission('dispatch.assign')
  await requirePermission('deliveries.manage')

  const { data: delivery, error } = await supabase
    .from('deliveries')
    .select('*')
    .eq('id', deliveryId)
    .single()
  if (error) throw error

  const { data: assignments, error: assignmentsError } = await supabase
    .from('delivery_assignments')
    .select('*')
    .eq('delivery_id', deliveryId)
    .order('assigned_at', { ascending: false })
  if (assignmentsError) throw assignmentsError
  const latest = effectiveLatest(assignments ?? [])

  if (!latest || !['offered', 'accepted'].includes(latest.status)) {
    throw new Error(
      'This delivery has no active assignment to reassign. Assign it from the dispatch queue instead.',
    )
  }
  // Terminal deliveries cannot be reassigned. Anything else —
  // assigned, accepted, or in progress up to arrived_at_destination
  // — can: the delivery keeps its current progress step.
  if (['delivered', 'failed', 'cancelled'].includes(delivery.status)) {
    throw new Error(
      `This delivery is ${deliveryStatusLabel(delivery.status).toLowerCase()} and cannot be reassigned.`,
    )
  }
  if (latest.driver_id === newDriverId) {
    throw new Error(
      'Choose a different driver — this driver already has the delivery.',
    )
  }

  const { data: driverRows, error: driversError } = await supabase
    .from('driver_profiles')
    .select('*')
    .in('id', [latest.driver_id, newDriverId])
  if (driversError) throw driversError
  const newDriver = (driverRows ?? []).find((d) => d.id === newDriverId)
  const previousDriver = (driverRows ?? []).find(
    (d) => d.id === latest.driver_id,
  )
  if (!newDriver) throw new Error('The chosen driver could not be found.')
  if (newDriver.status !== 'approved') {
    throw new Error('Only an approved driver can be assigned a delivery.')
  }
  if (!previousDriver) {
    throw new Error('The current driver could not be found.')
  }
  const adminId = await currentAdminId()
  const accounts = await loadProfilesById([
    newDriver.user_id,
    previousDriver.user_id,
  ])
  const newDriverName = displayName(
    accounts.get(newDriver.user_id),
    'Unknown driver',
  )
  const previousDriverName = displayName(
    accounts.get(previousDriver.user_id),
    'Unknown driver',
  )

  const { error: oldUpdateError } = await supabase
    .from('delivery_assignments')
    .update({ status: 'reassigned', reassignment_reason: trimmedReason })
    .eq('id', latest.id)
  if (oldUpdateError) {
    throw new Error(
      'The delivery could not be reassigned. The current assignment is unchanged — try again.',
    )
  }

  const { data: created, error: insertError } = await supabase
    .from('delivery_assignments')
    .insert({
      delivery_id: deliveryId,
      driver_id: newDriverId,
      status: 'offered',
      assigned_by: adminId,
      assigned_at: new Date().toISOString(),
      reassignment_reason: trimmedReason,
      previous_assignment_id: latest.id,
    })
    .select()
    .single()
  if (insertError) {
    throw new Error(
      'The previous assignment was marked as reassigned, but the new assignment could not be created. Check the assignment history and try again.',
    )
  }

  const newDriverTitle = `New delivery assignment: ${delivery.reference_number}`
  const newDriverBody = `You have been offered delivery ${delivery.reference_number}. Pick up from ${delivery.pickup_address}. Driver pay: ${money(delivery.driver_compensation)}. Open your assignments to accept or decline.`
  try {
    await notifyDriver(
      newDriver.user_id,
      newDriverTitle,
      newDriverBody,
      deliveryId,
    )
  } catch {
    throw new Error(
      'The delivery was reassigned, but the new driver could not be notified in the system. Tell the new driver directly about the assignment.',
    )
  }

  const previousDriverTitle = `Assignment moved: ${delivery.reference_number}`
  const previousDriverBody = `Delivery ${delivery.reference_number} has been moved to another driver. Reason: ${trimmedReason}`
  try {
    await notifyDriver(
      previousDriver.user_id,
      previousDriverTitle,
      previousDriverBody,
      deliveryId,
    )
  } catch {
    throw new Error(
      'The delivery was reassigned and the new driver was notified, but the previous driver could not be notified in the system. Tell the previous driver directly that the assignment was moved.',
    )
  }

  try {
    await writeAudit(
      'dispatch.reassign',
      'delivery_assignments',
      created.id,
      {
        assignment_id: latest.id,
        driver_name: previousDriverName,
        status: latest.status,
      },
      {
        reference_number: delivery.reference_number,
        driver_name: newDriverName,
        driver_compensation: delivery.driver_compensation,
        status: 'offered',
        previous_assignment_id: latest.id,
      },
      trimmedReason,
    )
  } catch {
    throw auditFailedError()
  }

  // Email copies of the same notifications, after the in-app rows
  // and the audit row are saved. Best-effort: a failure here never
  // fails the reassignment — the results are returned for the UI to
  // report plainly.
  const email = await sendEmailCopy(
    [newDriver.user_id],
    newDriverTitle,
    newDriverBody,
  )
  const previousEmail = await sendEmailCopy(
    [previousDriver.user_id],
    previousDriverTitle,
    previousDriverBody,
  )
  return { assignment: created, email, previousEmail }
}
