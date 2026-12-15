// Stage 6 data layer — admin-side delivery management.
//
// Creates, lists, edits and cancels deliveries. Every write requires
// the deliveries.manage permission: RLS enforces it on deliveries /
// delivery_items (0002), and the functions here also call
// requirePermission('deliveries.manage') first (Stage 5 pattern) so a
// missing permission fails fast in plain language.
//
// Status moves are enforced in the database by the
// validate_delivery_status_transition() trigger (0004); the
// DELIVERY_STATUS_TRANSITIONS map below mirrors it, and the UI only
// ever offers a move the map allows. A rejected write surfaces a
// plain-language error, never a raw database error (friendlyError).
//
// Assignment data is READ-ONLY here: assignments are created and
// changed by Dispatch (Stage 7). This module only shows them on the
// delivery detail page, with the assigned driver's name resolved.

import { supabase } from './supabase'
import type { Json } from './database.types'
import type {
  AuditLogRow,
  DeliveryAssignmentRow,
  DeliveryItemRow,
  DeliveryRow,
  DeliveryStatus,
  DriverProfileRow,
  ProfileRow,
} from './database.types'
import {
  auditFailedError,
  currentAdminId,
  deliveryStatusLabel,
  displayName,
  loadProfilesById,
  requirePermission,
  withActors,
  writeAudit,
  type AuditLogWithActor,
} from './adminData'
import { localInputToIso } from './format'

/** The status moves the database trigger (0004, as extended by
 *  0006) allows. New deliveries start as 'pending'; delivered /
 *  failed / cancelled are terminal. The 0006 additions over the
 *  0004 map are assigned → awaiting_assignment (a declined offer
 *  returns the delivery to the queue) and accepted → assigned
 *  (reassign after acceptance). */
export const DELIVERY_STATUS_TRANSITIONS: Record<
  DeliveryStatus,
  DeliveryStatus[]
> = {
  pending: ['awaiting_assignment', 'cancelled'],
  awaiting_assignment: ['assigned', 'cancelled'],
  assigned: ['accepted', 'awaiting_assignment', 'cancelled'],
  accepted: ['assigned', 'en_route_to_pickup', 'cancelled'],
  en_route_to_pickup: ['arrived_at_pickup', 'cancelled'],
  arrived_at_pickup: ['picked_up', 'cancelled'],
  picked_up: ['in_transit', 'failed'],
  in_transit: ['arrived_at_destination', 'failed'],
  arrived_at_destination: ['delivered', 'failed'],
  delivered: [],
  failed: [],
  cancelled: [],
}

/** True when the status is terminal — no outgoing transitions. */
export function isTerminalDeliveryStatus(status: DeliveryStatus): boolean {
  return DELIVERY_STATUS_TRANSITIONS[status].length === 0
}

/** Human-readable unique reference, e.g. DLV-20261201-7K3P. */
export function generateReferenceNumber(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let suffix = ''
  for (let i = 0; i < 4; i++) {
    suffix += chars[Math.floor(Math.random() * chars.length)]
  }
  return `DLV-${date}-${suffix}`
}

// ------------------------------------------------------------------ types ---

export interface DeliveryItemInput {
  /** Present for items already saved on the delivery. */
  id?: string
  description: string
  quantity: number
  special_handling: string | null
}

/** Everything the create / edit forms collect. Money and scheduled
 *  times arrive as input strings and are parsed here, in the data
 *  layer, so the pages never touch the database shape. */
export interface DeliveryFormInput {
  pickupContactName: string
  pickupContactPhone: string
  pickupAddress: string
  pickupInstructions: string
  destinationContactName: string
  destinationContactPhone: string
  destinationAddress: string
  deliveryInstructions: string
  specialHandling: string
  priority: 'standard' | 'express' | 'urgent'
  scheduledPickupAt: string
  scheduledDeliveryAt: string
  deliveryFee: string
  driverCompensation: string
  adminNotes: string
  items: DeliveryItemInput[]
}

export function emptyDeliveryForm(): DeliveryFormInput {
  return {
    pickupContactName: '',
    pickupContactPhone: '',
    pickupAddress: '',
    pickupInstructions: '',
    destinationContactName: '',
    destinationContactPhone: '',
    destinationAddress: '',
    deliveryInstructions: '',
    specialHandling: '',
    priority: 'standard',
    scheduledPickupAt: '',
    scheduledDeliveryAt: '',
    deliveryFee: '',
    driverCompensation: '',
    adminNotes: '',
    items: [{ description: '', quantity: 1, special_handling: null }],
  }
}

// -------------------------------------------------------------- validation --

function parseMoney(value: string, label: string): number {
  const trimmed = value.trim()
  if (!trimmed) return 0
  const amount = Number(trimmed)
  if (!Number.isFinite(amount) || amount < 0) {
    throw new Error(`${label} must be a number of 0 or more.`)
  }
  return amount
}

/** Plain-language validation for the create / edit forms. Throws on
 *  the first problem; blank fees count as 0. */
export function validateDeliveryInput(input: DeliveryFormInput): void {
  if (!input.pickupAddress.trim()) {
    throw new Error('A pickup address is required.')
  }
  if (!input.destinationAddress.trim()) {
    throw new Error('A destination address is required.')
  }
  if (input.items.length === 0) {
    throw new Error('Add at least one item to the delivery.')
  }
  for (const item of input.items) {
    if (!item.description.trim()) {
      throw new Error('Every item needs a description.')
    }
    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      throw new Error('Item quantities must be whole numbers of 1 or more.')
    }
  }
  parseMoney(input.deliveryFee, 'The delivery fee')
  parseMoney(input.driverCompensation, 'The driver pay')
  if (input.scheduledPickupAt.trim() && input.scheduledDeliveryAt.trim()) {
    const pickup = new Date(input.scheduledPickupAt)
    const delivery = new Date(input.scheduledDeliveryAt)
    if (
      !Number.isNaN(pickup.getTime()) &&
      !Number.isNaN(delivery.getTime()) &&
      delivery < pickup
    ) {
      throw new Error(
        'The scheduled delivery time cannot be before the scheduled pickup time.',
      )
    }
  }
}

/** The scalar delivery columns, built from a validated form input. */
function scalarColumns(input: DeliveryFormInput): Omit<
  DeliveryRow,
  'id' | 'reference_number' | 'status' | 'created_by' | 'created_at' | 'updated_at' | 'deleted_at'
> {
  const blank = (value: string): string | null =>
    value.trim() ? value.trim() : null
  return {
    priority: input.priority,
    pickup_contact_name: blank(input.pickupContactName),
    pickup_contact_phone: blank(input.pickupContactPhone),
    pickup_address: input.pickupAddress.trim(),
    pickup_instructions: blank(input.pickupInstructions),
    destination_contact_name: blank(input.destinationContactName),
    destination_contact_phone: blank(input.destinationContactPhone),
    destination_address: input.destinationAddress.trim(),
    delivery_instructions: blank(input.deliveryInstructions),
    special_handling: blank(input.specialHandling),
    scheduled_pickup_at: localInputToIso(input.scheduledPickupAt),
    scheduled_delivery_at: localInputToIso(input.scheduledDeliveryAt),
    delivery_fee: parseMoney(input.deliveryFee, 'The delivery fee'),
    driver_compensation: parseMoney(
      input.driverCompensation,
      'The driver pay',
    ),
    admin_notes: blank(input.adminNotes),
  }
}

/** True when a Supabase error is a duplicate-key violation (Postgres
 *  23505) — used to retry a colliding reference number. */
function isDuplicateKeyError(err: unknown): boolean {
  if (err && typeof err === 'object') {
    const code = (err as { code?: unknown }).code
    if (code === '23505') return true
    const message = (err as { message?: unknown }).message
    if (
      typeof message === 'string' &&
      /duplicate key/i.test(message)
    ) {
      return true
    }
  }
  return false
}

// ----------------------------------------------------------------- create ---

/**
 * Create a delivery and its items. Requires deliveries.manage. The
 * reference number is generated here (DLV-YYYYMMDD-XXXX); a collision
 * retries the whole insert up to 3 times with a fresh reference. If
 * the items insert fails, the just-created delivery row is deleted
 * again and the error says the delivery was not created. One audit row
 * (delivery.create); if the audit write fails, the delivery exists but
 * is reported as not recorded.
 */
export async function createDelivery(
  input: DeliveryFormInput,
): Promise<DeliveryRow> {
  await requirePermission('deliveries.manage')
  validateDeliveryInput(input)
  const adminId = await currentAdminId()
  const columns = scalarColumns(input)

  let lastError: unknown = null
  for (let attempt = 1; attempt <= 3; attempt++) {
    const referenceNumber = generateReferenceNumber()
    const { data: created, error } = await supabase
      .from('deliveries')
      .insert({
        ...columns,
        reference_number: referenceNumber,
        status: 'pending',
        created_by: adminId,
      })
      .select()
      .single()
    if (error) {
      if (isDuplicateKeyError(error) && attempt < 3) {
        lastError = error
        continue
      }
      throw error
    }

    const items = input.items.map((item) => ({
      delivery_id: created.id,
      description: item.description.trim(),
      quantity: item.quantity,
      special_handling: item.special_handling?.trim() || null,
    }))
    const { error: itemsError } = await supabase
      .from('delivery_items')
      .insert(items)
    if (itemsError) {
      // Roll the delivery back so no half-created delivery is left
      // behind; the delete is allowed for admins by RLS.
      await supabase.from('deliveries').delete().eq('id', created.id)
      throw new Error(
        'The delivery was not created because its items could not be saved. Try again.',
      )
    }

    try {
      await writeAudit(
        'delivery.create',
        'deliveries',
        created.id,
        null,
        {
          reference_number: referenceNumber,
          status: 'pending',
          priority: columns.priority,
          pickup_address: columns.pickup_address,
          destination_address: columns.destination_address,
        },
        null,
      )
    } catch {
      throw auditFailedError()
    }
    return created
  }
  throw lastError ?? new Error('The delivery could not be created. Try again.')
}

// ------------------------------------------------------------------- list ---

export interface DeliveryListItem {
  delivery: DeliveryRow
  itemCount: number
}

export interface DeliveryListFilter {
  /** 'all' or one DeliveryStatus; default 'all'. */
  status?: string
  /** 'all' or one priority; default 'all'. */
  priority?: string
  /** Free text matched against reference, addresses, contact names. */
  search?: string
  /** Created date (YYYY-MM-DD). */
  date?: string
}

/**
 * All deliveries, newest first (first 200 — the portal is small; a
 * server-side search is a later refinement). Items are loaded in a
 * second query and joined in code for the per-delivery item count.
 * Search, status, priority and date filtering are applied client-side
 * on the loaded page, same pattern as listDrivers.
 */
export async function listDeliveries(
  filter: DeliveryListFilter = {},
): Promise<DeliveryListItem[]> {
  const { data, error } = await supabase
    .from('deliveries')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200)
  if (error) throw error
  const deliveries = data ?? []

  const counts = new Map<string, number>()
  if (deliveries.length > 0) {
    const { data: items, error: itemsError } = await supabase
      .from('delivery_items')
      .select('delivery_id')
      .in(
        'delivery_id',
        deliveries.map((d) => d.id),
      )
    if (itemsError) throw itemsError
    for (const item of items ?? []) {
      counts.set(item.delivery_id, (counts.get(item.delivery_id) ?? 0) + 1)
    }
  }

  let result: DeliveryListItem[] = deliveries.map((delivery) => ({
    delivery,
    itemCount: counts.get(delivery.id) ?? 0,
  }))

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
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(search)
    })
  }
  if (filter.status && filter.status !== 'all') {
    result = result.filter((item) => item.delivery.status === filter.status)
  }
  if (filter.priority && filter.priority !== 'all') {
    result = result.filter(
      (item) => item.delivery.priority === filter.priority,
    )
  }
  if (filter.date) {
    result = result.filter(
      (item) => item.delivery.created_at.slice(0, 10) === filter.date,
    )
  }
  return result
}

// ----------------------------------------------------------------- detail ---

export interface DeliveryAssignmentWithDriver {
  assignment: DeliveryAssignmentRow
  driverName: string
  driverEmail: string | null
}

export interface DeliveryDetail {
  delivery: DeliveryRow
  items: DeliveryItemRow[]
  /** Assignments are read-only here — Dispatch (Stage 7) manages them. */
  assignments: DeliveryAssignmentWithDriver[]
  createdByName: string | null
  audit: AuditLogWithActor[]
}

/**
 * One delivery with its items, its assignments (driver names
 * resolved via driver_profiles → profiles) and its audit trail. The
 * audit trail covers the delivery itself AND its assignments and
 * events: dispatch writes dispatch.assign / dispatch.reassign with
 * the assignment as the target, and tracking corrections write
 * tracking.correct with the correction event row as the target, so
 * a delivery-only filter omitted them (Stage 12 live test F9).
 */
export async function loadDelivery(deliveryId: string): Promise<DeliveryDetail> {
  const { data: delivery, error } = await supabase
    .from('deliveries')
    .select('*')
    .eq('id', deliveryId)
    .single()
  if (error) throw error

  const [
    { data: items, error: itemsError },
    { data: assignments, error: assignmentsError },
    { data: events, error: eventsError },
  ] = await Promise.all([
    supabase
      .from('delivery_items')
      .select('*')
      .eq('delivery_id', deliveryId)
      .order('created_at', { ascending: true }),
    supabase
      .from('delivery_assignments')
      .select('*')
      .eq('delivery_id', deliveryId)
      .order('assigned_at', { ascending: false }),
    supabase
      .from('delivery_events')
      .select('id')
      .eq('delivery_id', deliveryId),
  ])
  if (itemsError) throw itemsError
  if (assignmentsError) throw assignmentsError
  if (eventsError) throw eventsError

  const assignmentList = assignments ?? []
  // Audit rows for the delivery, its assignments and its events —
  // newest first, first 50. This is what puts dispatch.assign /
  // dispatch.reassign / tracking.correct on the delivery's own
  // audit trail.
  const auditTargetIds = [
    deliveryId,
    ...assignmentList.map((a) => a.id),
    ...(events ?? []).map((e) => e.id),
  ]
  const { data: auditRows, error: auditError } = await supabase
    .from('audit_logs')
    .select('*')
    .in('target_id', auditTargetIds)
    .order('created_at', { ascending: false })
    .limit(50)
  if (auditError) throw auditError
  let assignmentsWithDrivers: DeliveryAssignmentWithDriver[] = []
  if (assignmentList.length > 0) {
    const { data: driverRows } = await supabase
      .from('driver_profiles')
      .select('*')
      .in(
        'id',
        assignmentList.map((a) => a.driver_id),
      )
    const driversById = new Map<string, DriverProfileRow>(
      (driverRows ?? []).map((d) => [d.id, d]),
    )
    const accounts = await loadProfilesById(
      (driverRows ?? []).map((d) => d.user_id),
    )
    assignmentsWithDrivers = assignmentList.map((assignment) => {
      const driver = driversById.get(assignment.driver_id)
      const account: ProfileRow | undefined = driver
        ? accounts.get(driver.user_id)
        : undefined
      return {
        assignment,
        driverName: account
          ? displayName(account, 'Unknown driver')
          : 'Unknown driver',
        driverEmail: account?.email ?? null,
      }
    })
  }

  const createdBy = delivery.created_by
    ? (await loadProfilesById([delivery.created_by])).get(delivery.created_by)
    : undefined

  return {
    delivery,
    items: items ?? [],
    assignments: assignmentsWithDrivers,
    createdByName: createdBy
      ? displayName(createdBy, 'Unknown')
      : null,
    audit: await withActors((auditRows ?? []) as AuditLogRow[]),
  }
}

// ----------------------------------------------------------------- update ---

/**
 * Edit a delivery's details and items. Requires deliveries.manage.
 * Only changed scalar fields are written; items are synced (removed
 * rows deleted, changed rows updated, new rows inserted). One audit
 * row (delivery.update) holds the changed scalar fields plus an items
 * summary when the items changed. If the delivery update succeeds but
 * the items sync fails, the error says the details were saved but the
 * items list could not be fully saved — the page reloads to show the
 * true state.
 */
export async function updateDelivery(
  deliveryId: string,
  input: DeliveryFormInput,
): Promise<DeliveryRow> {
  await requirePermission('deliveries.manage')
  validateDeliveryInput(input)

  const { data: current, error } = await supabase
    .from('deliveries')
    .select('*')
    .eq('id', deliveryId)
    .single()
  if (error) throw error
  const { data: currentItems, error: itemsError } = await supabase
    .from('delivery_items')
    .select('*')
    .eq('delivery_id', deliveryId)
    .order('created_at', { ascending: true })
  if (itemsError) throw itemsError

  const columns = scalarColumns(input)
  const previous: Record<string, Json> = {}
  const next: Record<string, Json> = {}
  const update: Partial<DeliveryRow> = {}
  for (const key of Object.keys(columns) as Array<keyof typeof columns>) {
    const oldValue = current[key] as Json
    const newValue = columns[key] as Json
    // Compare by value, not by string form: scheduled times may be
    // stored with a different offset suffix for the same instant, and
    // money is numeric.
    let changed: boolean
    if (
      (key === 'scheduled_pickup_at' || key === 'scheduled_delivery_at') &&
      oldValue !== null &&
      newValue !== null
    ) {
      changed =
        new Date(oldValue as string).getTime() !==
        new Date(newValue as string).getTime()
    } else if (
      (key === 'delivery_fee' || key === 'driver_compensation') &&
      oldValue !== null &&
      newValue !== null
    ) {
      changed = Number(oldValue) !== Number(newValue)
    } else {
      changed = String(oldValue ?? '') !== String(newValue ?? '')
    }
    if (changed) {
      previous[key] = oldValue
      next[key] = newValue
      ;(update as Record<string, Json>)[key] = newValue
    }
  }

  let updated = current
  if (Object.keys(update).length > 0) {
    const { data, error: updateError } = await supabase
      .from('deliveries')
      .update(update)
      .eq('id', deliveryId)
      .select()
      .single()
    if (updateError) throw updateError
    updated = data
  }

  // Sync items: delete removed, update changed, insert new.
  const previousItems = currentItems ?? []
  const previousById = new Map(previousItems.map((item) => [item.id, item]))
  const keptIds = new Set(
    input.items
      .map((item) => item.id)
      .filter((id): id is string => Boolean(id)),
  )
  const toDelete = previousItems.filter((item) => !keptIds.has(item.id))
  const toInsert = input.items.filter((item) => !item.id)
  const toUpdate = input.items.filter((item) => {
    if (!item.id) return false
    const existing = previousById.get(item.id)
    if (!existing) return false
    return (
      existing.description !== item.description.trim() ||
      existing.quantity !== item.quantity ||
      (existing.special_handling ?? null) !==
        (item.special_handling?.trim() || null)
    )
  })
  const itemsChanged =
    toDelete.length > 0 || toInsert.length > 0 || toUpdate.length > 0

  if (itemsChanged) {
    try {
      if (toDelete.length > 0) {
        const { error: deleteError } = await supabase
          .from('delivery_items')
          .delete()
          .in(
            'id',
            toDelete.map((item) => item.id),
          )
        if (deleteError) throw deleteError
      }
      for (const item of toUpdate) {
        const itemId = item.id
        if (!itemId) continue
        const { error: itemError } = await supabase
          .from('delivery_items')
          .update({
            description: item.description.trim(),
            quantity: item.quantity,
            special_handling: item.special_handling?.trim() || null,
          })
          .eq('id', itemId)
        if (itemError) throw itemError
      }
      if (toInsert.length > 0) {
        const { error: insertError } = await supabase
          .from('delivery_items')
          .insert(
            toInsert.map((item) => ({
              delivery_id: deliveryId,
              description: item.description.trim(),
              quantity: item.quantity,
              special_handling: item.special_handling?.trim() || null,
            })),
          )
        if (insertError) throw insertError
      }
    } catch {
      throw new Error(
        'The delivery details were saved, but the items list could not be fully saved. Reload the page to see the current items.',
      )
    }
  }

  if (Object.keys(update).length === 0 && !itemsChanged) {
    return updated
  }

  const previousValue: Record<string, Json> = { ...previous }
  const newValue: Record<string, Json> = { ...next }
  if (itemsChanged) {
    previousValue.items = { count: previousItems.length }
    newValue.items = {
      added: toInsert.length,
      updated: toUpdate.length,
      removed: toDelete.length,
    }
  }
  try {
    await writeAudit(
      'delivery.update',
      'deliveries',
      deliveryId,
      previousValue,
      newValue,
      null,
    )
  } catch {
    throw auditFailedError()
  }
  return updated
}

// ------------------------------------------------------------------ status --

/**
 * Move a delivery to a new status. Requires deliveries.manage. Only a
 * move the transition map allows is attempted — anything else is
 * refused in plain language before touching the row, and a rejected
 * database write is never shown raw.
 */
export async function changeDeliveryStatus(
  deliveryId: string,
  newStatus: DeliveryStatus,
  reason: string | null,
): Promise<DeliveryRow> {
  await requirePermission('deliveries.manage')
  const { data: current, error } = await supabase
    .from('deliveries')
    .select('*')
    .eq('id', deliveryId)
    .single()
  if (error) throw error

  if (!DELIVERY_STATUS_TRANSITIONS[current.status].includes(newStatus)) {
    throw new Error(
      `A ${deliveryStatusLabel(current.status).toLowerCase()} delivery cannot move to ${deliveryStatusLabel(newStatus).toLowerCase()}.`,
    )
  }

  const { data: updated, error: updateError } = await supabase
    .from('deliveries')
    .update({ status: newStatus })
    .eq('id', deliveryId)
    .select()
    .single()
  if (updateError) throw updateError

  try {
    await writeAudit(
      'delivery.status_change',
      'deliveries',
      deliveryId,
      { status: current.status },
      { status: newStatus },
      reason?.trim() || null,
    )
  } catch {
    throw auditFailedError()
  }
  return updated
}

/**
 * Cancel a delivery. A reason is required. Cancel is only offered by
 * the UI from statuses the transition map allows it from.
 *
 * Cancelling propagates (Stage 12 fix, item 21 / migration 0014):
 * the delivery's open assignments (offered / accepted) are marked
 * cancelled with the note 'Delivery cancelled', so the driver side
 * no longer shows the delivery as in progress, and the delivery's
 * pending (unread) in-app notifications are withdrawn (deleted_at
 * set — the same soft-delete withdrawNotification() uses). The
 * database trigger in migration 0014 does the same work for ANY
 * status change to 'cancelled', so it is authoritative; this
 * data-layer step mirrors it for the UI cancel path and is a no-op
 * once the trigger has run. If the mirror step fails (for example
 * the caller lacks dispatch.assign for the assignment update), the
 * error says plainly that the delivery itself WAS cancelled but
 * the propagation could not be completed from here.
 */
export async function cancelDelivery(
  deliveryId: string,
  reason: string,
): Promise<DeliveryRow> {
  if (!reason.trim()) {
    throw new Error('A reason is required to cancel a delivery.')
  }
  const cancelled = await changeDeliveryStatus(
    deliveryId,
    'cancelled',
    reason,
  )
  try {
    await propagateCancellation(deliveryId)
  } catch {
    throw new Error(
      `Delivery ${cancelled.reference_number} was cancelled, but its open assignments and pending notifications could not be updated from here. Reload the page — the database applies the cancellation to those rows automatically once migration 0014 is applied.`,
    )
  }
  return cancelled
}

/**
 * Mirror of migration 0014's trigger: cancel the delivery's open
 * assignments and withdraw its pending in-app notifications.
 * Idempotent — rows already cancelled / withdrawn are untouched, so
 * calling it after the trigger has run changes nothing.
 */
async function propagateCancellation(deliveryId: string): Promise<void> {
  const { error: assignmentError } = await supabase
    .from('delivery_assignments')
    .update({ status: 'cancelled', reassignment_reason: 'Delivery cancelled' })
    .eq('delivery_id', deliveryId)
    .in('status', ['offered', 'accepted'])
  if (assignmentError) throw assignmentError
  const { error: notificationError } = await supabase
    .from('notifications')
    .update({ deleted_at: new Date().toISOString() })
    .eq('related_delivery_id', deliveryId)
    .eq('channel', 'in_app')
    .is('deleted_at', null)
    .eq('is_read', false)
  if (notificationError) throw notificationError
}
