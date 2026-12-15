// Stage 10 data layer — admin-side offers and notifications
// management.
//
// This module writes exactly the rows the driver side already reads
// (src/lib/driverData.ts): driver_offers + offer_eligibility +
// offer_responses for offers, notifications for in-app messages. No
// second model is invented here, and nothing in this module changes
// how the driver side reads those rows.
//
// HOW VISIBILITY WORKS (must stay in sync with loadOffers in
// driverData.ts): a driver sees an offer only when the offer's
// status is 'active', an offer_eligibility row marks them eligible,
// and the current time falls inside starts_at / ends_at. So:
// * 'draft' offers are never visible to drivers.
// * "Publish now" sets status 'active' (starts_at defaults to now).
// * "Schedule" is an 'active' offer with a future starts_at — the
//   driver side filters it out until that time arrives. There is no
//   separate scheduled state in the schema.
// * 'paused', 'cancelled' and 'expired' offers are never visible to
//   drivers. An offer whose ends_at has passed is also hidden by the
//   driver-side date filter even while its status is still 'active',
//   so the admin list shows it as "Ended" until an admin marks it
//   expired.
//
// ELIGIBILITY / TARGETING: the schema has no driver-group table, so
// no grouping system is invented here. An offer or notification is
// targeted at individual drivers (chosen from approved drivers) or
// at "all approved drivers" — a filter on the existing driver
// status, not a group. Eligibility rows carry an optional reason
// the driver sees next to the offer.
//
// NOTIFICATIONS ARE IN-APP FIRST. Every notification row is channel
// 'in_app' with one row per recipient driver; the admin list shows
// delivery / read state exactly as the driver side records it
// (is_read / read_at). After the rows are saved, a copy is also sent
// by email through src/lib/emailNotifications.ts (Mailjet) — see
// sendEmailCopy() below: the email is best-effort, it never fails
// the send, and a failed email is never reported as sent. No SMS is
// sent anywhere.
//
// PERMISSIONS AND RLS (migrations 0002_rls.sql — see
// docs/BACKEND.md):
// * driver_offers and offer_eligibility writes require
//   has_permission('offers.manage') — enforced by RLS, and checked
//   FIRST here via requirePermission() so the refusal is in plain
//   language.
// * notifications INSERT requires is_admin() only — RLS does NOT
//   check has_permission('notifications.manage'). That permission is
//   UI / data-layer only: an admin without it never sees the send
//   controls here, but the database would still accept an insert
//   from any admin. Do not claim backend enforcement for it.
// * offer_responses are never written from the admin side — drivers
//   answer offers themselves; this module only reads responses.
// * Every write below writes one audit row via writeAudit(); if the
//   audit write fails after the change saved, the function throws
//   auditFailedError() — the action is never presented as recorded
//   when it is not.

import { supabase } from './supabase'
import type { Json } from './database.types'
import type {
  DriverOfferRow,
  NotificationRow,
  OfferEligibilityRow,
  OfferResponseRow,
  OfferStatus,
  ProfileRow,
} from './database.types'
import {
  auditFailedError,
  currentAdminId,
  displayName,
  listDrivers,
  loadProfilesById,
  requirePermission,
  writeAudit,
  type DriverListItem,
} from './adminData'
import { fromCents, parseMoneyInput } from './financeData'
import {
  sendNotificationEmail,
  type EmailRecipient,
  type EmailSendResult,
} from './emailNotifications'
import { money } from './format'

// ------------------------------------------------------------- labels ------

export function offerStatusLabel(status: OfferStatus): string {
  switch (status) {
    case 'draft':
      return 'Draft'
    case 'active':
      return 'Active'
    case 'paused':
      return 'Paused'
    case 'expired':
      return 'Expired'
    case 'cancelled':
      return 'Cancelled'
  }
}

export function offerStatusTone(
  status: OfferStatus,
): 'approved' | 'rejected' | 'pending' | 'under_review' | 'neutral' {
  switch (status) {
    case 'active':
      return 'approved'
    case 'draft':
      return 'under_review'
    case 'paused':
      return 'pending'
    case 'expired':
    case 'cancelled':
      return 'rejected'
  }
}

export function offerResponseLabel(
  status: OfferResponseRow['status'],
): string {
  switch (status) {
    case 'pending':
      return 'No answer yet'
    case 'accepted':
      return 'Accepted'
    case 'declined':
      return 'Declined'
    case 'expired':
      return 'Expired'
  }
}

/** True when the offer's end date has passed (whether or not an
 *  admin has marked it expired yet). The driver side already hides
 *  it in this state. */
export function offerHasEnded(offer: DriverOfferRow): boolean {
  return Boolean(offer.ends_at && new Date(offer.ends_at) < new Date())
}

// ------------------------------------------------------- driver lookup -----

/** Approved drivers an admin can target, with their account names.
 *  Only approved drivers are offered work or sent offers — a driver
 *  still waiting for approval is never targeted. */
export async function loadTargetableDrivers(): Promise<DriverListItem[]> {
  return listDrivers({ status: 'approved' })
}

// ---------------------------------------------------------------- offers --

export interface OfferWithStats {
  offer: DriverOfferRow
  /** Eligible drivers, with names resolved. */
  eligible: Array<{ driver: DriverListItem; reason: string | null }>
  responses: OfferResponseRow[]
  acceptedCount: number
  declinedCount: number
  /** Eligible drivers who have not answered yet (no response row, or
   *  a response still 'pending'). */
  awaitingCount: number
  /** Active offer whose end date has passed — hidden from drivers
   *  already, waiting to be marked expired. */
  hasEnded: boolean
}

async function joinOfferStats(
  offers: DriverOfferRow[],
): Promise<OfferWithStats[]> {
  if (offers.length === 0) return []
  const offerIds = offers.map((o) => o.id)
  const [
    { data: eligibility, error: eligError },
    { data: responses, error: respError },
    drivers,
  ] = await Promise.all([
    supabase
      .from('offer_eligibility')
      .select('*')
      .in('offer_id', offerIds)
      .eq('eligible', true),
    supabase.from('offer_responses').select('*').in('offer_id', offerIds),
    listDrivers(),
  ])
  if (eligError) throw eligError
  if (respError) throw respError

  const driverById = new Map(drivers.map((d) => [d.driver.id, d]))
  const eligibilityByOffer = new Map<string, OfferEligibilityRow[]>()
  for (const row of eligibility ?? []) {
    const list = eligibilityByOffer.get(row.offer_id) ?? []
    list.push(row)
    eligibilityByOffer.set(row.offer_id, list)
  }
  const responsesByOffer = new Map<string, OfferResponseRow[]>()
  for (const row of responses ?? []) {
    const list = responsesByOffer.get(row.offer_id) ?? []
    list.push(row)
    responsesByOffer.set(row.offer_id, list)
  }

  return offers.map((offer) => {
    const eligibleRows = eligibilityByOffer.get(offer.id) ?? []
    const offerResponses = responsesByOffer.get(offer.id) ?? []
    const responseByDriver = new Map(
      offerResponses.map((r) => [r.driver_id, r]),
    )
    const acceptedCount = offerResponses.filter(
      (r) => r.status === 'accepted',
    ).length
    const declinedCount = offerResponses.filter(
      (r) => r.status === 'declined',
    ).length
    const awaitingCount = eligibleRows.filter((e) => {
      const response = responseByDriver.get(e.driver_id)
      return !response || response.status === 'pending'
    }).length
    return {
      offer,
      eligible: eligibleRows
        .map((row) => ({
          driver: driverById.get(row.driver_id),
          reason: row.reason,
        }))
        .filter(
          (entry): entry is { driver: DriverListItem; reason: string | null } =>
            Boolean(entry.driver),
        ),
      responses: offerResponses,
      acceptedCount,
      declinedCount,
      awaitingCount,
      hasEnded: offer.status === 'active' && offerHasEnded(offer),
    }
  })
}

/** All offers, newest first (first 200 — the portal is small). */
export async function listOffers(): Promise<OfferWithStats[]> {
  const { data, error } = await supabase
    .from('driver_offers')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200)
  if (error) throw error
  return joinOfferStats(data ?? [])
}

/** One offer with its eligibility and responses. */
export async function loadOfferDetail(
  offerId: string,
): Promise<OfferWithStats> {
  const { data, error } = await supabase
    .from('driver_offers')
    .select('*')
    .eq('id', offerId)
    .single()
  if (error) throw error
  const [detail] = await joinOfferStats([data])
  return detail
}

export type OfferPublishMode = 'now' | 'scheduled' | 'draft'

export interface CreateOfferInput {
  title: string
  description: string | null
  /** Reward in dollars as typed, e.g. "12.50" — parsed to integer
   *  cents and stored as dollars via fromCents. */
  rewardDollars: string
  publishMode: OfferPublishMode
  startsAt: string | null
  endsAt: string | null
  /** Driver profile ids to make eligible. Empty means "no drivers
   *  yet" — the offer can still be saved as a draft, but it cannot
   *  be published until at least one driver is eligible. */
  driverIds: string[]
  /** Every driver currently approved. When true, driverIds is
   *  ignored and eligibility is set from the approved list at
   *  creation time. */
  allApproved: boolean
  eligibilityReason: string | null
}

function validateOfferDates(
  startsAt: string | null,
  endsAt: string | null,
  publishMode: OfferPublishMode,
): void {
  if (startsAt && endsAt && new Date(endsAt) <= new Date(startsAt)) {
    throw new Error('The end date must be after the start date.')
  }
  if (publishMode === 'scheduled') {
    if (!startsAt) {
      throw new Error('Choose a start date to schedule this offer.')
    }
    if (new Date(startsAt) <= new Date()) {
      throw new Error(
        'The scheduled start date must be in the future. To publish now, choose "Publish now".',
      )
    }
  }
  if (publishMode === 'now' && endsAt && new Date(endsAt) <= new Date()) {
    throw new Error('This offer has already ended. Choose a later end date.')
  }
}

async function resolveTargetDriverIds(
  input: Pick<CreateOfferInput, 'driverIds' | 'allApproved'>,
): Promise<string[]> {
  if (!input.allApproved) return [...new Set(input.driverIds)]
  const approved = await loadTargetableDrivers()
  return approved.map((d) => d.driver.id)
}

async function insertEligibility(
  offerId: string,
  driverIds: string[],
  reason: string | null,
): Promise<void> {
  if (driverIds.length === 0) return
  const { error } = await supabase.from('offer_eligibility').insert(
    driverIds.map((driverId) => ({
      offer_id: offerId,
      driver_id: driverId,
      eligible: true,
      reason: reason?.trim() ? reason.trim() : null,
    })),
  )
  if (error) throw error
}

/**
 * Create an offer with its eligibility rows. Requires
 * offers.manage (checked FIRST — RLS enforces it too). The reward
 * must be above $0.00. A draft may have no eligible drivers; a
 * published or scheduled offer must have at least one.
 */
export async function createOffer(
  input: CreateOfferInput,
): Promise<DriverOfferRow> {
  const title = input.title.trim()
  if (!title) throw new Error('Give the offer a title.')
  const rewardCents = parseMoneyInput(input.rewardDollars)
  if (rewardCents === null || rewardCents <= 0) {
    throw new Error('Enter a reward above $0.00, for example 12.50.')
  }
  validateOfferDates(input.startsAt, input.endsAt, input.publishMode)
  const driverIds = await resolveTargetDriverIds(input)
  if (input.publishMode !== 'draft' && driverIds.length === 0) {
    throw new Error(
      'Choose at least one driver before publishing or scheduling this offer. Save it as a draft to add drivers later.',
    )
  }

  await requirePermission('offers.manage')
  const adminId = await currentAdminId()
  const now = new Date().toISOString()
  const status: OfferStatus = input.publishMode === 'draft' ? 'draft' : 'active'
  const startsAt =
    input.publishMode === 'now' ? (input.startsAt ?? now) : input.startsAt

  const { data, error } = await supabase
    .from('driver_offers')
    .insert({
      title,
      description: input.description?.trim() || null,
      incentive_amount: fromCents(rewardCents),
      status,
      starts_at: startsAt,
      ends_at: input.endsAt,
      created_by: adminId,
    })
    .select()
    .single()
  if (error) throw error

  try {
    await insertEligibility(
      data.id,
      driverIds,
      input.eligibilityReason,
    )
  } catch (err) {
    // The offer exists but its eligibility did not save — say so
    // plainly instead of pretending the offer is ready.
    throw new Error(
      'The offer was created, but its eligible drivers could not be saved. Open the offer and set its drivers again.',
    )
  }

  try {
    await writeAudit(
      'offer.create',
      'driver_offers',
      data.id,
      null,
      {
        title,
        status,
        reward_cents: rewardCents,
        eligible_drivers: driverIds.length,
      },
      null,
    )
  } catch {
    throw auditFailedError()
  }
  return data
}

export interface UpdateOfferInput {
  title: string
  description: string | null
  rewardDollars: string
  startsAt: string | null
  endsAt: string | null
}

/**
 * Edit a draft offer. Only drafts can be edited — once an offer is
 * published, its terms are fixed so drivers are never shown one
 * reward and paid another; change who sees it with eligibility
 * instead, or cancel it and create a new one. Requires
 * offers.manage.
 */
export async function updateOfferDraft(
  offerId: string,
  input: UpdateOfferInput,
): Promise<DriverOfferRow> {
  const title = input.title.trim()
  if (!title) throw new Error('Give the offer a title.')
  const rewardCents = parseMoneyInput(input.rewardDollars)
  if (rewardCents === null || rewardCents <= 0) {
    throw new Error('Enter a reward above $0.00, for example 12.50.')
  }
  validateOfferDates(input.startsAt, input.endsAt, 'draft')

  await requirePermission('offers.manage')
  const { data: current, error } = await supabase
    .from('driver_offers')
    .select('*')
    .eq('id', offerId)
    .single()
  if (error) throw error
  if (current.status !== 'draft') {
    throw new Error(
      `Only a draft offer can be edited. This offer is ${offerStatusLabel(current.status).toLowerCase()}.`,
    )
  }

  const { data, error: updateError } = await supabase
    .from('driver_offers')
    .update({
      title,
      description: input.description?.trim() || null,
      incentive_amount: fromCents(rewardCents),
      starts_at: input.startsAt,
      ends_at: input.endsAt,
    })
    .eq('id', offerId)
    .select()
    .single()
  if (updateError) throw updateError

  try {
    await writeAudit(
      'offer.update',
      'driver_offers',
      offerId,
      { title: current.title, incentive_amount: current.incentive_amount },
      { title, incentive_amount: fromCents(rewardCents) },
      null,
    )
  } catch {
    throw auditFailedError()
  }
  return data
}

export type OfferStatusAction = 'publish' | 'pause' | 'cancel' | 'expire'

const OFFER_ACTION_AUDIT: Record<OfferStatusAction, string> = {
  publish: 'offer.publish',
  pause: 'offer.pause',
  cancel: 'offer.cancel',
  expire: 'offer.expire',
}

const OFFER_ACTION_TARGET: Record<OfferStatusAction, OfferStatus> = {
  publish: 'active',
  pause: 'paused',
  cancel: 'cancelled',
  expire: 'expired',
}

/**
 * Move an offer between statuses. Requires offers.manage. Publish
 * refuses when the offer has no eligible drivers or its end date
 * has already passed. Every move writes one audit row.
 */
export async function setOfferStatus(
  offerId: string,
  action: OfferStatusAction,
): Promise<DriverOfferRow> {
  await requirePermission('offers.manage')
  const { data: current, error } = await supabase
    .from('driver_offers')
    .select('*')
    .eq('id', offerId)
    .single()
  if (error) throw error

  const allowedFrom: Record<OfferStatusAction, OfferStatus[]> = {
    publish: ['draft', 'paused'],
    pause: ['active'],
    cancel: ['draft', 'paused', 'active'],
    expire: ['active', 'paused'],
  }
  if (!allowedFrom[action].includes(current.status)) {
    throw new Error(
      `A ${offerStatusLabel(current.status).toLowerCase()} offer cannot be ${action === 'publish' ? 'published' : action === 'pause' ? 'paused' : action === 'cancel' ? 'cancelled' : 'marked expired'} from here.`,
    )
  }
  if (action === 'publish') {
    if (current.ends_at && new Date(current.ends_at) <= new Date()) {
      throw new Error(
        'This offer has already ended. Cancel it and create a new one with a later end date.',
      )
    }
    const { count, error: countError } = await supabase
      .from('offer_eligibility')
      .select('id', { count: 'exact', head: true })
      .eq('offer_id', offerId)
      .eq('eligible', true)
    if (countError) throw countError
    if (!count) {
      throw new Error(
        'This offer has no eligible drivers. Add drivers first, then publish.',
      )
    }
  }

  const target = OFFER_ACTION_TARGET[action]
  const update: Partial<DriverOfferRow> =
    action === 'publish' && !current.starts_at
      ? { status: target, starts_at: new Date().toISOString() }
      : { status: target }
  const { data, error: updateError } = await supabase
    .from('driver_offers')
    .update(update)
    .eq('id', offerId)
    .select()
    .single()
  if (updateError) throw updateError

  try {
    await writeAudit(
      OFFER_ACTION_AUDIT[action],
      'driver_offers',
      offerId,
      { status: current.status },
      { status: target },
      null,
    )
  } catch {
    throw auditFailedError()
  }
  return data
}

/**
 * Replace an offer's eligible drivers (individual drivers, or all
 * currently approved drivers). Drivers removed here stop seeing the
 * offer — their past responses stay on record. Requires
 * offers.manage. One audit row per change.
 */
export async function setOfferEligibility(
  offerId: string,
  input: { driverIds: string[]; allApproved: boolean; reason: string | null },
): Promise<void> {
  await requirePermission('offers.manage')
  const { data: current, error } = await supabase
    .from('driver_offers')
    .select('id,title,status')
    .eq('id', offerId)
    .single()
  if (error) throw error
  if (current.status === 'cancelled' || current.status === 'expired') {
    throw new Error(
      `Drivers cannot be changed on a ${offerStatusLabel(current.status).toLowerCase()} offer.`,
    )
  }
  const driverIds = await resolveTargetDriverIds(input)
  const { error: deleteError } = await supabase
    .from('offer_eligibility')
    .delete()
    .eq('offer_id', offerId)
  if (deleteError) throw deleteError
  try {
    await insertEligibility(offerId, driverIds, input.reason)
  } catch {
    throw new Error(
      'The old eligible drivers were removed, but the new list could not be saved. Set the drivers again.',
    )
  }
  try {
    await writeAudit(
      'offer.eligibility',
      'offer_eligibility',
      offerId,
      null,
      { offer_id: offerId, eligible_drivers: driverIds.length },
      input.reason?.trim() || null,
    )
  } catch {
    throw auditFailedError()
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
 * Never throws and never fails the send — a lookup or send failure
 * comes back as a 'failed' result for the UI to report plainly.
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

/**
 * Send an in-app notification about an offer to its eligible
 * drivers — one row per driver, linked to the offer. Drivers who
 * already have a notification for this offer are skipped, so a
 * second send only reaches drivers added since the first. Requires
 * notifications.manage (UI / data-layer only — see the header note).
 * After the rows are saved, an email copy is sent (best-effort —
 * see sendEmailCopy); the returned `email` result says what
 * happened to the copy, and never changes the in-app result.
 */
export async function notifyOfferDrivers(
  offerId: string,
): Promise<{ sent: number; skipped: number; email: EmailSendResult }> {
  await requirePermission('notifications.manage')
  const { data: offer, error } = await supabase
    .from('driver_offers')
    .select('*')
    .eq('id', offerId)
    .single()
  if (error) throw error

  const [{ data: eligibility, error: eligError }, { data: existing }] =
    await Promise.all([
      supabase
        .from('offer_eligibility')
        .select('driver_id')
        .eq('offer_id', offerId)
        .eq('eligible', true),
      supabase
        .from('notifications')
        .select('user_id')
        .eq('related_offer_id', offerId)
        .is('deleted_at', null),
    ])
  if (eligError) throw eligError
  const eligibleIds = (eligibility ?? []).map((e) => e.driver_id)
  if (eligibleIds.length === 0) {
    throw new Error('This offer has no eligible drivers to notify.')
  }
  const { data: drivers, error: driversError } = await supabase
    .from('driver_profiles')
    .select('id,user_id')
    .in('id', eligibleIds)
  if (driversError) throw driversError
  const alreadyNotified = new Set((existing ?? []).map((n) => n.user_id))
  const targets = (drivers ?? []).filter(
    (d) => d.user_id && !alreadyNotified.has(d.user_id),
  )
  if (targets.length === 0) {
    throw new Error(
      'Every eligible driver has already been notified about this offer.',
    )
  }

  const body = offer.description?.trim()
    ? offer.description.trim()
    : `A new offer is available. Reward ${money(offer.incentive_amount)}.`
  const { error: insertError } = await supabase
    .from('notifications')
    .insert(
      targets.map((d) => ({
        user_id: d.user_id as string,
        title: `New offer: ${offer.title}`,
        body,
        channel: 'in_app' as const,
        related_offer_id: offerId,
      })),
    )
  if (insertError) throw insertError

  try {
    await writeAudit(
      'notification.send',
      'notifications',
      null,
      null,
      {
        title: `New offer: ${offer.title}`,
        related_offer_id: offerId,
        recipients: targets.length,
      } as unknown as Json,
      null,
    )
  } catch {
    throw auditFailedError()
  }
  const email = await sendEmailCopy(
    targets.map((d) => d.user_id as string),
    `New offer: ${offer.title}`,
    body,
  )
  return { sent: targets.length, skipped: alreadyNotified.size, email }
}

// -------------------------------------------------------- notifications ----

export interface NotificationWithRecipient {
  notification: NotificationRow
  recipient: ProfileRow | null
  /** Title of the linked offer, when the notification is about one. */
  offerTitle: string | null
}

export interface NotificationFilter {
  search?: string
  /** 'all' (default), 'read' or 'unread'. */
  read?: string
}

/**
 * Sent in-app notifications, newest first (first 100). Rows are one
 * per recipient, so a notification sent to 20 drivers appears as 20
 * rows with the same title. Withdrawn rows (deleted_at set) are not
 * listed — drivers never see them.
 */
export async function listNotifications(
  filter: NotificationFilter = {},
): Promise<NotificationWithRecipient[]> {
  const { data, error } = await supabase
    .from('notifications')
    .select('*')
    .eq('channel', 'in_app')
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(100)
  if (error) throw error
  const rows = data ?? []
  if (rows.length === 0) return []

  const accounts = await loadProfilesById(rows.map((r) => r.user_id))
  const offerIds = [...new Set(rows.map((r) => r.related_offer_id).filter((id): id is string => Boolean(id)))]
  let offerTitleById = new Map<string, string>()
  if (offerIds.length > 0) {
    const { data: offers, error: offersError } = await supabase
      .from('driver_offers')
      .select('id,title')
      .in('id', offerIds)
    if (offersError) throw offersError
    offerTitleById = new Map((offers ?? []).map((o) => [o.id, o.title]))
  }

  let items: NotificationWithRecipient[] = rows.map((notification) => ({
    notification,
    recipient: accounts.get(notification.user_id) ?? null,
    offerTitle: notification.related_offer_id
      ? (offerTitleById.get(notification.related_offer_id) ?? null)
      : null,
  }))

  if (filter.read === 'read') {
    items = items.filter((i) => i.notification.is_read)
  } else if (filter.read === 'unread') {
    items = items.filter((i) => !i.notification.is_read)
  }
  const search = filter.search?.trim().toLowerCase()
  if (search) {
    items = items.filter((item) => {
      const haystack = [
        item.notification.title,
        item.notification.body ?? '',
        displayName(item.recipient, ''),
        item.recipient?.email ?? '',
        item.offerTitle ?? '',
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(search)
    })
  }
  return items
}

export interface SendNotificationInput {
  title: string
  body: string | null
  driverIds: string[]
  /** Every driver currently approved. When true, driverIds is
   *  ignored. */
  allApproved: boolean
  relatedOfferId: string | null
}

/**
 * Send an in-app notification to individual drivers or to all
 * approved drivers — one row per recipient. Requires
 * notifications.manage (UI / data-layer only — see the header
 * note). After the rows are saved, an email copy is sent
 * (best-effort — see sendEmailCopy); the returned `email` result
 * says what happened to the copy, and never changes the in-app
 * result. No SMS is sent anywhere.
 */
export async function sendNotification(
  input: SendNotificationInput,
): Promise<{ sent: number; email: EmailSendResult }> {
  const title = input.title.trim()
  if (!title) throw new Error('Give the notification a title.')
  const driverIds = await resolveTargetDriverIds(input)
  if (driverIds.length === 0) {
    throw new Error('Choose at least one driver to send this to.')
  }
  if (input.relatedOfferId) {
    const { data, error } = await supabase
      .from('driver_offers')
      .select('id')
      .eq('id', input.relatedOfferId)
      .maybeSingle()
    if (error) throw error
    if (!data) throw new Error('That linked offer no longer exists.')
  }

  await requirePermission('notifications.manage')
  const { data: drivers, error } = await supabase
    .from('driver_profiles')
    .select('id,user_id')
    .in('id', driverIds)
  if (error) throw error
  const targets = (drivers ?? []).filter(
    (d): d is { id: string; user_id: string } => Boolean(d.user_id),
  )
  if (targets.length === 0) {
    throw new Error('None of the chosen drivers have an account to send to.')
  }

  const { error: insertError } = await supabase
    .from('notifications')
    .insert(
      targets.map((d) => ({
        user_id: d.user_id,
        title,
        body: input.body?.trim() || null,
        channel: 'in_app' as const,
        related_offer_id: input.relatedOfferId,
      })),
    )
  if (insertError) throw insertError

  try {
    await writeAudit(
      'notification.send',
      'notifications',
      null,
      null,
      {
        title,
        related_offer_id: input.relatedOfferId,
        recipients: targets.length,
      } as unknown as Json,
      null,
    )
  } catch {
    throw auditFailedError()
  }
  const email = await sendEmailCopy(
    targets.map((d) => d.user_id),
    title,
    input.body?.trim() || null,
  )
  return { sent: targets.length, email }
}

/**
 * Withdraw a sent notification (soft delete — sets deleted_at).
 * Drivers stop seeing it; the row is kept for the record. Requires
 * notifications.manage. One audit row.
 */
export async function withdrawNotification(
  notificationId: string,
): Promise<void> {
  await requirePermission('notifications.manage')
  const { data: current, error } = await supabase
    .from('notifications')
    .select('*')
    .eq('id', notificationId)
    .single()
  if (error) throw error
  if (current.deleted_at) {
    throw new Error('This notification has already been withdrawn.')
  }
  const now = new Date().toISOString()
  const { error: updateError } = await supabase
    .from('notifications')
    .update({ deleted_at: now })
    .eq('id', notificationId)
  if (updateError) throw updateError
  try {
    await writeAudit(
      'notification.withdraw',
      'notifications',
      notificationId,
      { title: current.title },
      { title: current.title, deleted_at: now },
      null,
    )
  } catch {
    throw auditFailedError()
  }
}
