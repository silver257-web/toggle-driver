// Stage 11 data layer — admin support management and reports.
//
// Support works with the EXACT rows the driver side already writes
// (src/lib/driverData.ts): support_tickets with the ticket_status
// enum ('open' | 'in_progress' | 'waiting_on_driver' | 'resolved' |
// 'closed') and support_messages with sender_id = the author's Auth
// user id. A delivery-linked problem is recorded in the ticket
// subject/body — the schema has no delivery link on support_tickets.
// Tickets carry no file attachments by design.
//
// Schema gaps (see docs/BACKEND.md):
// * support_tickets.assigned_to exists (references profiles), so
//   assignment needs no migration — the assignee is an admin user.
// * There is NO internal-notes column or table in the applied
//   schema. Migration 0008 (supabase/migrations/
//   0008_support_internal_notes.sql) adds an admin-only
//   support_ticket_notes table, but it is NOT applied live yet. The
//   notes functions below detect that (the table is missing) and
//   report it instead of failing or faking notes in a visible
//   message. Notes are never written into support_messages — a
//   message there is visible to the driver.
//
// Permissions: support.manage and reports.view are UI / data-layer
// only — no RLS policy references them (see the RLS table in
// docs/BACKEND.md). The RLS policies on support_tickets /
// support_messages check is_admin() only, so every write below
// checks requirePermission('support.manage') FIRST and refuses in
// plain language. Every sensitive action writes one audit row via
// the audit_action RPC; if the audit write fails after the update,
// the function throws the established "saved but NOT recorded"
// error.

import { supabase } from './supabase'
import type {
  ProfileRow,
  SupportMessageRow,
  SupportTicketNoteRow,
  SupportTicketRow,
  TicketStatus,
} from './database.types'
import {
  auditFailedError,
  currentAdminId,
  displayName,
  loadActiveAdmins,
  loadProfilesById,
  requirePermission,
  withActors,
  writeAudit,
  type AdminWithAccount,
  type AuditLogWithActor,
} from './adminData'
import { toCents } from './financeData'

// ------------------------------------------------------------- statuses ----

/** All five ticket statuses from the ticket_status enum (0001). */
export const TICKET_STATUSES: TicketStatus[] = [
  'open',
  'in_progress',
  'waiting_on_driver',
  'resolved',
  'closed',
]

export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  waiting_on_driver: 'Waiting on driver',
  resolved: 'Resolved',
  closed: 'Closed',
}

export function ticketStatusLabel(status: TicketStatus): string {
  return TICKET_STATUS_LABELS[status] ?? status
}

/** Badge tone for a ticket status (StatusBadge tones). */
export function ticketStatusTone(
  status: TicketStatus,
): 'approved' | 'rejected' | 'pending' | 'under_review' | 'neutral' {
  switch (status) {
    case 'open':
      return 'pending'
    case 'in_progress':
    case 'waiting_on_driver':
      return 'under_review'
    case 'resolved':
      return 'approved'
    case 'closed':
      return 'neutral'
  }
}

export const TICKET_CATEGORIES: Array<{ value: string; label: string }> = [
  { value: 'delivery', label: 'Delivery' },
  { value: 'payout', label: 'Payout' },
  { value: 'account', label: 'Account' },
  { value: 'documents', label: 'Documents' },
  { value: 'other', label: 'Other' },
]

export function ticketCategoryLabel(category: string | null): string {
  if (!category) return 'General'
  return (
    TICKET_CATEGORIES.find((c) => c.value === category)?.label ?? category
  )
}

// ------------------------------------------------------------ ticket list --

export interface AdminTicketItem {
  ticket: SupportTicketRow
  driverName: string
  driverEmail: string | null
  driverProfileId: string
  messageCount: number
  /** Last message time, for "last activity" sorting display. */
  lastMessageAt: string | null
  assigneeName: string | null
}

export interface TicketListFilter {
  /** 'all' or one TicketStatus; default 'all'. */
  status?: string
  /** Free text matched against subject, driver name/email, category. */
  search?: string
}

/**
 * All tickets, newest first (first 200 — the portal is small; a
 * server-side search is a later refinement, same as listDrivers).
 * Search and status filtering are applied client-side on the loaded
 * page. Reading tickets needs no permission — any admin may read
 * them (RLS allows admin select); writes are gated separately.
 */
export async function listAdminTickets(
  filter: TicketListFilter = {},
): Promise<AdminTicketItem[]> {
  const { data: tickets, error } = await supabase
    .from('support_tickets')
    .select('*')
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(200)
  if (error) throw error
  if (!tickets || tickets.length === 0) return []

  const ticketIds = tickets.map((t) => t.id)
  const driverIds = [...new Set(tickets.map((t) => t.driver_id))]

  const [{ data: messages }, { data: drivers }] = await Promise.all([
    supabase
      .from('support_messages')
      .select('ticket_id,created_at')
      .in('ticket_id', ticketIds)
      .order('created_at', { ascending: false }),
    supabase.from('driver_profiles').select('*').in('id', driverIds),
  ])

  const driverById = new Map((drivers ?? []).map((d) => [d.id, d]))
  const accounts = await loadProfilesById(
    (drivers ?? []).map((d) => d.user_id),
  )
  const assigneeAccounts = await loadProfilesById(
    tickets.map((t) => t.assigned_to).filter((id): id is string => Boolean(id)),
  )

  const countByTicket = new Map<string, number>()
  const lastByTicket = new Map<string, string>()
  for (const msg of messages ?? []) {
    countByTicket.set(
      msg.ticket_id,
      (countByTicket.get(msg.ticket_id) ?? 0) + 1,
    )
    if (!lastByTicket.has(msg.ticket_id)) {
      lastByTicket.set(msg.ticket_id, msg.created_at)
    }
  }

  let items: AdminTicketItem[] = tickets.map((ticket) => {
    const driver = driverById.get(ticket.driver_id)
    const account = driver ? accounts.get(driver.user_id) : undefined
    const assignee = ticket.assigned_to
      ? assigneeAccounts.get(ticket.assigned_to)
      : undefined
    return {
      ticket,
      driverName: displayName(account, 'Unknown driver'),
      driverEmail: account?.email ?? null,
      driverProfileId: ticket.driver_id,
      messageCount: countByTicket.get(ticket.id) ?? 0,
      lastMessageAt: lastByTicket.get(ticket.id) ?? null,
      assigneeName: assignee ? displayName(assignee, 'Unknown') : null,
    }
  })

  const search = filter.search?.trim().toLowerCase()
  if (search) {
    items = items.filter((item) => {
      const haystack = [
        item.ticket.subject,
        ticketCategoryLabel(item.ticket.category),
        item.driverName,
        item.driverEmail ?? '',
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(search)
    })
  }
  if (filter.status && filter.status !== 'all') {
    items = items.filter((item) => item.ticket.status === filter.status)
  }
  return items
}

/** Open + in-progress ticket count, for the admin dashboard tile. */
export async function loadOpenTicketCount(): Promise<number> {
  const { count, error } = await supabase
    .from('support_tickets')
    .select('id', { count: 'exact', head: true })
    .is('deleted_at', null)
    .in('status', ['open', 'in_progress'])
  if (error) throw error
  return count ?? 0
}

// ---------------------------------------------------------- ticket detail --

export interface AdminTicketDetail {
  ticket: SupportTicketRow
  driver: ProfileRow | null
  driverProfileId: string
  messages: SupportMessageRow[]
  /** sender_id -> display name, for every message author. */
  senderNames: Map<string, string>
  /** True when the sender is an admin (has an active admin role). */
  senderIsAdmin: Map<string, boolean>
  assigneeName: string | null
  /** Admin-only internal notes (migration 0008). Empty + available
   *  false when the table does not exist yet — never shown to the
   *  driver either way. */
  notes: SupportTicketNoteRow[]
  notesAvailable: boolean
  notesAuthorNames: Map<string, string>
  audit: AuditLogWithActor[]
}

/**
 * Everything the ticket detail page needs: the ticket, its full
 * message thread (oldest first), who wrote each message, the
 * driver, the assignee, admin-only notes, and the audit trail for
 * this ticket.
 */
export async function loadAdminTicketDetail(
  ticketId: string,
): Promise<AdminTicketDetail> {
  const { data: ticket, error } = await supabase
    .from('support_tickets')
    .select('*')
    .eq('id', ticketId)
    .single()
  if (error) throw error

  const [
    { data: messages },
    { data: driver },
    notesResult,
    { data: auditRows },
  ] = await Promise.all([
    supabase
      .from('support_messages')
      .select('*')
      .eq('ticket_id', ticketId)
      .order('created_at', { ascending: true }),
    supabase
      .from('driver_profiles')
      .select('*')
      .eq('id', ticket.driver_id)
      .maybeSingle(),
    loadTicketNotes(ticketId),
    supabase
      .from('audit_logs')
      .select('*')
      .eq('target_type', 'support_tickets')
      .eq('target_id', ticketId)
      .order('created_at', { ascending: false })
      .limit(50),
  ])

  const messageList = messages ?? []
  const senderIds = [...new Set(messageList.map((m) => m.sender_id))]
  const accounts = await loadProfilesById([
    ...senderIds,
    ...(driver ? [driver.user_id] : []),
    ...(ticket.assigned_to ? [ticket.assigned_to] : []),
    ...notesResult.notes.map((n) => n.author_id),
  ])

  // Which senders are admins (for the "Driver" / "Support" label).
  // A message from the ticket's driver is the driver; any other
  // sender with an active admin role is support staff.
  const senderIsAdmin = new Map<string, boolean>()
  if (senderIds.length > 0) {
    const { data: adminRows } = await supabase
      .from('admin_roles')
      .select('user_id')
      .in('user_id', senderIds)
      .eq('is_active', true)
    const adminIds = new Set((adminRows ?? []).map((r) => r.user_id))
    for (const id of senderIds) senderIsAdmin.set(id, adminIds.has(id))
  }

  const senderNames = new Map<string, string>()
  for (const id of senderIds) {
    senderNames.set(id, displayName(accounts.get(id), 'Unknown'))
  }

  const notesAuthorNames = new Map<string, string>()
  for (const note of notesResult.notes) {
    notesAuthorNames.set(
      note.author_id,
      displayName(accounts.get(note.author_id), 'Unknown'),
    )
  }

  return {
    ticket,
    driver: driver ? (accounts.get(driver.user_id) ?? null) : null,
    driverProfileId: ticket.driver_id,
    messages: messageList,
    senderNames,
    senderIsAdmin,
    assigneeName: ticket.assigned_to
      ? displayName(accounts.get(ticket.assigned_to), 'Unknown')
      : null,
    notes: notesResult.notes,
    notesAvailable: notesResult.available,
    notesAuthorNames,
    audit: await withActors(auditRows ?? []),
  }
}

// ------------------------------------------------------------ ticket writes

/**
 * Reply to the driver on a ticket. Writes a support_messages row
 * the driver side already reads (their Support page shows it as a
 * "Support" message). Requires support.manage. Audited
 * (support.reply); if the audit write fails after the message
 * saved, throws the "saved but NOT recorded" error.
 */
export async function replyToTicket(
  ticketId: string,
  body: string,
): Promise<SupportMessageRow> {
  const trimmed = body.trim()
  if (!trimmed) throw new Error('Write a reply first.')
  await requirePermission('support.manage')
  const adminId = await currentAdminId()

  const { data, error } = await supabase
    .from('support_messages')
    .insert({ ticket_id: ticketId, sender_id: adminId, body: trimmed })
    .select()
    .single()
  if (error) throw error

  try {
    await writeAudit(
      'support.reply',
      'support_tickets',
      ticketId,
      null,
      { message_id: data.id },
      null,
    )
  } catch {
    throw auditFailedError()
  }
  return data
}

/**
 * Change a ticket's status. Requires support.manage. The
 * updated_at trigger (0004) moves updated_at on the same update.
 * Audited (support.status_change).
 */
export async function changeTicketStatus(
  ticketId: string,
  status: TicketStatus,
): Promise<SupportTicketRow> {
  await requirePermission('support.manage')

  const { data: current, error } = await supabase
    .from('support_tickets')
    .select('*')
    .eq('id', ticketId)
    .single()
  if (error) throw error
  if (current.status === status) return current

  const { data: updated, error: updateError } = await supabase
    .from('support_tickets')
    .update({ status })
    .eq('id', ticketId)
    .select()
    .single()
  if (updateError) throw updateError

  try {
    await writeAudit(
      'support.status_change',
      'support_tickets',
      ticketId,
      { status: current.status },
      { status: updated.status },
      null,
    )
  } catch {
    throw auditFailedError()
  }
  return updated
}

/**
 * Assign a ticket to a staff member (an admin user — the existing
 * admin/role data; there is no separate staff table). Pass null to
 * unassign. Requires support.manage. Audited (support.assign).
 */
export async function assignTicket(
  ticketId: string,
  adminUserId: string | null,
): Promise<SupportTicketRow> {
  await requirePermission('support.manage')

  const { data: current, error } = await supabase
    .from('support_tickets')
    .select('*')
    .eq('id', ticketId)
    .single()
  if (error) throw error
  if (current.assigned_to === adminUserId) return current

  const { data: updated, error: updateError } = await supabase
    .from('support_tickets')
    .update({ assigned_to: adminUserId })
    .eq('id', ticketId)
    .select()
    .single()
  if (updateError) throw updateError

  try {
    await writeAudit(
      'support.assign',
      'support_tickets',
      ticketId,
      { assigned_to: current.assigned_to },
      { assigned_to: updated.assigned_to },
      null,
    )
  } catch {
    throw auditFailedError()
  }
  return updated
}

/** Active admins, for the assign dropdown. */
export async function loadAssignableAdmins(): Promise<AdminWithAccount[]> {
  return loadActiveAdmins()
}

// ------------------------------------------------------------ internal notes

/**
 * Load the admin-only notes on a ticket. Returns available: false
 * (and no notes) when migration 0008 has not been applied yet —
 * the table simply does not exist. Notes are never shown to the
 * driver: the migration's RLS allows admins only.
 */
export async function loadTicketNotes(
  ticketId: string,
): Promise<{ notes: SupportTicketNoteRow[]; available: boolean }> {
  const { data, error } = await supabase
    .from('support_ticket_notes')
    .select('*')
    .eq('ticket_id', ticketId)
    .order('created_at', { ascending: true })
  if (error) {
    if (isMissingTableError(error)) return { notes: [], available: false }
    throw error
  }
  return { notes: data ?? [], available: true }
}

/** True when a Supabase error means the table does not exist yet. */
function isMissingTableError(error: { message?: string; code?: string }): boolean {
  return (
    error.code === 'PGRST205' ||
    /Could not find the table|relation .* does not exist/i.test(
      error.message ?? '',
    )
  )
}

/**
 * Add an admin-only internal note. Requires support.manage. The
 * note is visible to admins only — it is NEVER written into
 * support_messages, so the driver never sees it. When migration
 * 0008 has not been applied yet, this refuses in plain language
 * instead of failing with a database error. Audited
 * (support.note_add).
 */
export async function addTicketNote(
  ticketId: string,
  body: string,
): Promise<SupportTicketNoteRow> {
  const trimmed = body.trim()
  if (!trimmed) throw new Error('Write a note first.')
  await requirePermission('support.manage')
  const adminId = await currentAdminId()

  const { data, error } = await supabase
    .from('support_ticket_notes')
    .insert({ ticket_id: ticketId, author_id: adminId, body: trimmed })
    .select()
    .single()
  if (error) {
    if (isMissingTableError(error)) {
      throw new Error(
        'Internal notes are not available yet — migration 0008 has not been applied to the database. Ask the operations team to apply it first.',
      )
    }
    throw error
  }

  try {
    await writeAudit(
      'support.note_add',
      'support_tickets',
      ticketId,
      null,
      { note_id: data.id },
      null,
    )
  } catch {
    throw auditFailedError()
  }
  return data
}

// ---------------------------------------------------------------- reports --

export interface ReportRange {
  /** Inclusive start date (YYYY-MM-DD), or null for all time. */
  from?: string | null
  /** Inclusive end date (YYYY-MM-DD), or null for all time. */
  to?: string | null
}

/** One bucket of a time series (day or week label + count + amount). */
export interface ReportSeriesPoint {
  label: string
  deliveries: number
  /** Earnings in integer cents. */
  earningsCents: number
}

export interface ReportData {
  from: string | null
  to: string | null
  driversByStatus: Array<{ label: string; count: number }>
  totalDrivers: number
  newDriversInRange: number
  deliveriesByStatus: Array<{ label: string; count: number }>
  totalDeliveries: number
  newDeliveriesInRange: number
  /** Earnings total in integer cents. */
  earningsCents: number
  earningsByType: Array<{ label: string; cents: number }>
  /** Payouts created in the range, by current status: count + amount in integer cents. */
  payoutsByStatus: Array<{
    label: string
    count: number
    cents: number
  }>
  totalPayoutsCents: number
  offersByStatus: Array<{ label: string; count: number }>
  totalOffers: number
  offerResponses: Array<{ label: string; count: number }>
  notificationsSent: number
  ticketsByStatus: Array<{ label: string; count: number }>
  totalTickets: number
  newTicketsInRange: number
  ticketsByCategory: Array<{ label: string; count: number }>
  openTickets: number
  /** Audit activity: action name -> count, most frequent first. */
  auditByAction: Array<{ action: string; count: number }>
  totalAuditActions: number
  recentAudit: AuditLogWithActor[]
  /** Deliveries created + earnings per day/week in the range. */
  series: ReportSeriesPoint[]
  seriesBucket: 'day' | 'week'
}

const EARNING_TYPE_LABELS: Record<string, string> = {
  delivery: 'Delivery',
  tip: 'Tip',
  bonus: 'Bonus',
  incentive: 'Incentive',
  adjustment: 'Adjustment',
}

const PAYOUT_STATUS_LABELS: Record<string, string> = {
  under_review: 'Under review',
  processing: 'Processing',
  paid_out: 'Paid out',
}

const OFFER_STATUS_LABELS: Record<string, string> = {
  draft: 'Draft',
  active: 'Active',
  paused: 'Paused',
  cancelled: 'Cancelled',
  expired: 'Expired',
}

const OFFER_RESPONSE_LABELS: Record<string, string> = {
  pending: 'Pending',
  accepted: 'Accepted',
  declined: 'Declined',
  expired: 'Expired',
}

/** Inclusive range bounds as ISO timestamps, or nulls for all time. */
function rangeBounds(range: ReportRange): {
  fromIso: string | null
  toIso: string | null
} {
  return {
    fromIso: range.from ? `${range.from}T00:00:00` : null,
    toIso: range.to ? `${range.to}T23:59:59` : null,
  }
}

function inRange(
  createdAt: string,
  fromIso: string | null,
  toIso: string | null,
): boolean {
  if (fromIso && createdAt < fromIso) return false
  if (toIso && createdAt > toIso) return false
  return true
}

/**
 * All report figures, computed live from the real tables — no
 * invented numbers. Date-range filters apply to "new in range"
 * counts, the time series, earnings/payout totals, offer responses
 * and audit activity; driver, delivery and offer status breakdowns
 * are current totals (a status is a "now" fact, not a dated one).
 * The payout breakdown covers payouts created in the range,
 * grouped by their current status, so it adds up to the
 * "Payouts in range" total. Every figure is an honest count or
 * a sum in integer cents; empty tables produce zeros and empty
 * states, never placeholders.
 */
export async function loadReportData(
  range: ReportRange = {},
): Promise<ReportData> {
  const { fromIso, toIso } = rangeBounds(range)
  const [
    { data: drivers, error: driversError },
    { data: deliveries, error: deliveriesError },
    { data: earnings, error: earningsError },
    { data: payouts, error: payoutsError },
    { data: offers, error: offersError },
    { data: responses, error: responsesError },
    { data: notifications, error: notificationsError },
    { data: tickets, error: ticketsError },
    { data: audit, error: auditError },
  ] = await Promise.all([
    supabase.from('driver_profiles').select('status,created_at'),
    supabase.from('deliveries').select('status,created_at'),
    supabase.from('driver_earnings').select('amount,earning_type,created_at'),
    supabase.from('payouts').select('amount,status,created_at'),
    supabase.from('driver_offers').select('status,created_at'),
    supabase.from('offer_responses').select('status,created_at'),
    supabase
      .from('notifications')
      .select('id,created_at')
      .eq('channel', 'in_app')
      .is('deleted_at', null),
    supabase
      .from('support_tickets')
      .select('status,category,created_at')
      .is('deleted_at', null),
    supabase.from('audit_logs').select('*').order('created_at', {
      ascending: false,
    }),
  ])
  if (driversError) throw driversError
  if (deliveriesError) throw deliveriesError
  if (earningsError) throw earningsError
  if (payoutsError) throw payoutsError
  if (offersError) throw offersError
  if (responsesError) throw responsesError
  if (notificationsError) throw notificationsError
  if (ticketsError) throw ticketsError
  if (auditError) throw auditError

  const driverList = drivers ?? []
  const deliveryList = deliveries ?? []
  const earningList = earnings ?? []
  const payoutList = payouts ?? []
  const offerList = offers ?? []
  const responseList = responses ?? []
  const notificationList = notifications ?? []
  const ticketList = tickets ?? []
  const auditList = audit ?? []

  const countBy = <T,>(
    rows: T[],
    key: (row: T) => string,
  ): Map<string, number> => {
    const map = new Map<string, number>()
    for (const row of rows) {
      const k = key(row)
      map.set(k, (map.get(k) ?? 0) + 1)
    }
    return map
  }

  const driverStatusCounts = countBy(driverList, (d) => d.status)
  const deliveryStatusCounts = countBy(deliveryList, (d) => d.status)
  const ticketStatusCounts = countBy(ticketList, (t) => t.status)
  const ticketCategoryCounts = countBy(ticketList, (t) =>
    ticketCategoryLabel(t.category),
  )
  const offerStatusCounts = countBy(offerList, (o) => o.status)
  // Offer responses are date-filtered like the other dated figures
  // (Stage 12 fix, F4): the old code built this figure from ALL
  // responses with no range filter, and labelled every non-accepted
  // response "Declined" — pending and expired responses were counted
  // as declined, with duplicate "Declined N" entries. Each of the
  // four offer_response statuses (pending / accepted / declined /
  // expired) now gets its own label, merged by label, and only
  // responses created in the range are counted.
  const responsesInRange = responseList.filter((r) =>
    inRange(r.created_at, fromIso, toIso),
  )
  const responseStatusCounts = countBy(responsesInRange, (r) => r.status)

  const earningsInRange = earningList.filter((e) =>
    inRange(e.created_at, fromIso, toIso),
  )
  const earningsCents = earningsInRange.reduce(
    (s, e) => s + toCents(e.amount),
    0,
  )
  const earningsByTypeCents = new Map<string, number>()
  for (const e of earningsInRange) {
    const label = EARNING_TYPE_LABELS[e.earning_type] ?? e.earning_type
    earningsByTypeCents.set(
      label,
      (earningsByTypeCents.get(label) ?? 0) + toCents(e.amount),
    )
  }

  const payoutsInRange = payoutList.filter((p) =>
    inRange(p.created_at, fromIso, toIso),
  )
  const payoutByStatus = new Map<string, { count: number; cents: number }>()
  for (const p of payoutsInRange) {
    const label = PAYOUT_STATUS_LABELS[p.status] ?? p.status
    const entry = payoutByStatus.get(label) ?? { count: 0, cents: 0 }
    entry.count += 1
    entry.cents += toCents(p.amount)
    payoutByStatus.set(label, entry)
  }

  const auditInRange = auditList.filter((a) =>
    inRange(a.created_at, fromIso, toIso),
  )
  const auditByActionCounts = countBy(auditInRange, (a) => a.action)
  const auditByAction = [...auditByActionCounts.entries()]
    .map(([action, count]) => ({ action, count }))
    .sort((a, b) => b.count - a.count)

  // Time series: deliveries created + earnings per bucket. Day
  // buckets for ranges up to 31 days, week buckets above that.
  const series = buildSeries(
    deliveryList,
    earningList,
    range.from ?? null,
    range.to ?? null,
  )

  return {
    from: range.from ?? null,
    to: range.to ?? null,
    driversByStatus: [
      'pending',
      'under_review',
      'approved',
      'rejected',
      'suspended',
      'deactivated',
    ].map((status) => ({
      label: statusLabelFor(status, 'driver'),
      count: driverStatusCounts.get(status) ?? 0,
    })),
    totalDrivers: driverList.length,
    newDriversInRange: driverList.filter((d) =>
      inRange(d.created_at, fromIso, toIso),
    ).length,
    deliveriesByStatus: [...deliveryStatusCounts.entries()]
      .map(([status, count]) => ({
        label: statusLabelFor(status, 'delivery'),
        count,
      }))
      .sort((a, b) => b.count - a.count),
    totalDeliveries: deliveryList.length,
    newDeliveriesInRange: deliveryList.filter((d) =>
      inRange(d.created_at, fromIso, toIso),
    ).length,
    earningsCents,
    earningsByType: [...earningsByTypeCents.entries()]
      .map(([label, cents]) => ({ label, cents }))
      .sort((a, b) => b.cents - a.cents),
    payoutsByStatus: [...payoutByStatus.entries()]
      .map(([label, v]) => ({ label, count: v.count, cents: v.cents }))
      .sort((a, b) => b.count - a.count),
    totalPayoutsCents: payoutsInRange.reduce(
      (s, p) => s + toCents(p.amount),
      0,
    ),
    offersByStatus: [...offerStatusCounts.entries()]
      .map(([status, count]) => ({
        label: OFFER_STATUS_LABELS[status] ?? status,
        count,
      }))
      .sort((a, b) => b.count - a.count),
    totalOffers: offerList.length,
    offerResponses: [...responseStatusCounts.entries()]
      .map(([status, count]) => ({
        label: OFFER_RESPONSE_LABELS[status] ?? status,
        count,
      }))
      .sort((a, b) => b.count - a.count),
    notificationsSent: notificationList.filter((n) =>
      inRange(n.created_at, fromIso, toIso),
    ).length,
    ticketsByStatus: TICKET_STATUSES.map((status) => ({
      label: ticketStatusLabel(status),
      count: ticketStatusCounts.get(status) ?? 0,
    })),
    totalTickets: ticketList.length,
    newTicketsInRange: ticketList.filter((t) =>
      inRange(t.created_at, fromIso, toIso),
    ).length,
    ticketsByCategory: [...ticketCategoryCounts.entries()]
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count),
    openTickets:
      (ticketStatusCounts.get('open') ?? 0) +
      (ticketStatusCounts.get('in_progress') ?? 0),
    auditByAction,
    totalAuditActions: auditInRange.length,
    recentAudit: await withActors(auditInRange.slice(0, 10)),
    series: series.points,
    seriesBucket: series.bucket,
  }
}

function statusLabelFor(status: string, kind: 'driver' | 'delivery'): string {
  if (kind === 'driver') {
    const labels: Record<string, string> = {
      pending: 'Pending',
      under_review: 'Under review',
      approved: 'Approved',
      rejected: 'Rejected',
      suspended: 'Suspended',
      deactivated: 'Deactivated',
    }
    return labels[status] ?? status
  }
  return status
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

function buildSeries(
  deliveries: Array<{ created_at: string }>,
  earnings: Array<{ created_at: string; amount: number }>,
  from: string | null,
  to: string | null,
): { points: ReportSeriesPoint[]; bucket: 'day' | 'week' } {
  const now = new Date()
  const end = to ? new Date(`${to}T23:59:59`) : now
  const start = from
    ? new Date(`${from}T00:00:00`)
    : new Date(end.getTime() - 29 * 24 * 60 * 60 * 1000)
  const spanDays = Math.max(
    1,
    Math.ceil((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)),
  )
  const bucket: 'day' | 'week' = spanDays <= 31 ? 'day' : 'week'
  const bucketMs = (bucket === 'day' ? 1 : 7) * 24 * 60 * 60 * 1000
  const bucketCount = Math.min(
    52,
    Math.ceil((end.getTime() - start.getTime() + 1) / bucketMs),
  )

  const points: ReportSeriesPoint[] = []
  for (let i = 0; i < bucketCount; i++) {
    const bucketStart = new Date(start.getTime() + i * bucketMs)
    const bucketEnd = new Date(bucketStart.getTime() + bucketMs)
    const label =
      bucket === 'day'
        ? bucketStart.toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
          })
        : `Wk of ${bucketStart.toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
          })}`
    const deliveriesCount = deliveries.filter((d) => {
      const t = new Date(d.created_at).getTime()
      return t >= bucketStart.getTime() && t < bucketEnd.getTime()
    }).length
    const earningsCents = earnings
      .filter((e) => {
        const t = new Date(e.created_at).getTime()
        return t >= bucketStart.getTime() && t < bucketEnd.getTime()
      })
      .reduce((s, e) => s + toCents(e.amount), 0)
    points.push({ label, deliveries: deliveriesCount, earningsCents })
  }
  return { points, bucket }
}
