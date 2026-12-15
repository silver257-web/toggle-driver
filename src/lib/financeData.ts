// Stage 9 data layer — Earnings & Payouts (financial system),
// reworked to the per-delivery payout model (Ann's correction,
// 2026-12-01).
//
// All money math is done in INTEGER CENTS (toCents / fromCents) —
// never floating-point money math. Amounts are stored in the
// database as numeric(12,2) dollars and formatted for display with
// money() from src/lib/format.ts.
//
// THE MONEY MODEL — one formula, used identically on the admin side
// (here) and the driver side (loadEarnings in driverData.ts):
//
//   available = Σ(driver_earnings.amount)
//             + Σ(earnings_adjustments.amount)
//             − Σ(payouts.amount where status IN
//                  ('under_review','processing','paid_out'))
//             + Σ(payout_transactions.amount where
//                  transaction_type IN ('refunded','reversed'))
//
// Payouts are PER DELIVERY. A payout is created only by approving a
// delivered delivery (approveDelivery(), from the proof-review page):
// its amount is the delivery's recorded earnings plus adjustments
// linked to those earnings, and it starts 'under_review'. A Super
// Admin then approves it (under_review → processing) and marks it
// paid out (processing → paid_out). A payout that cannot be paid
// returns to under_review with a failure reason — there are only
// three payout states, and a failed or cancelled payout no longer
// exists as a state. A refund/reversal returns money to the driver,
// so it is added back by the formula; refunds and reversals are only
// possible on a paid_out payout.
//
// Transaction types used in payout_transactions (free text):
// 'created', 'paid', 'failed', 'refunded', 'reversed'. Amounts on
// transaction rows are always positive; the type distinguishes the
// direction. ('failed' is a ledger entry for a payout that could
// not be paid and returned to under_review — it is not a payout
// status.)
//
// RLS facts this module builds against (migrations 0002_rls.sql and
// proposed 0007 — see docs/BACKEND.md):
//
// * driver_earnings: INSERT requires has_permission
//   ('earnings.manage'). NO UPDATE or DELETE policy for anyone —
//   append-only, except the payout-link UPDATE policy from migration
//   0007 (payout_id only, guarded by trigger). driver_profiles.id
//   is NOT the auth user id; driver_profiles.user_id references
//   profiles.id.
// * earnings_adjustments: INSERT requires has_permission
//   ('earnings.adjust'). Append-only. amount may be negative.
// * payouts: INSERT/UPDATE require has_permission
//   ('payouts.process'). NO DELETE policy. Moving a payout TO
//   'processing' or 'paid_out' additionally requires
//   has_permission('payouts.approve') — enforced by the trigger in
//   migration 0011 (Stage 12 fix, C9).
// * payout_transactions: INSERT requires has_permission
//   ('payouts.process'). Append-only.
// * driver_payout_accounts (migration 0007, APPLIED live
//   2026-12-01): one row per driver with their bank / payment
//   details, entered at the KYC step of onboarding. Since migration
//   0012 (Stage 12 fix, D2.7) only the owning driver may SELECT
//   their row; admins with payouts.process read bank name + last 4
//   through masked_payout_account() instead (see
//   loadPayoutAccountDisplay).
// * Linking earnings to a payout (setting driver_earnings.payout_id)
//   needs the admin UPDATE policy + trigger guard from migration
//   0007. Until 0007 is applied, approveDelivery() creates the
//   payout but cannot link the earnings, and says so in plain
//   language instead of failing silently.
//
// Every write function checks its permission FIRST via
// requirePermission() (adminData.ts) and writes one audit row; if
// the audit write fails after the data change saved, it throws
// auditFailedError(). No real money moves anywhere — payouts here
// are records only; a payout provider integration is a later step.
//
// Bank-detail security: the full account number and the routing
// number are NEVER displayed, logged or written to an audit row.
// The UI shows the bank name plus the last 4 digits of the account
// number only (maskAccountNumber in src/lib/driverProfile.ts).

import { supabase } from './supabase'
import {
  auditFailedError,
  currentAdminId,
  displayName,
  loadProfilesById,
  requirePermission,
  writeAudit,
} from './adminData'
import type { Json } from './database.types'
import { displayPayoutStatus } from './format'
import { isMissingTableError } from './driverProfile'
import type {
  DeliveryAssignmentRow,
  DeliveryRow,
  DriverEarningRow,
  EarningsAdjustmentRow,
  PayoutRow,
  PayoutStatus,
  PayoutTransactionRow,
} from './database.types'

// ------------------------------------------------------------ money -----

/** Dollars (numeric(12,2) from the database) to integer cents. */
export function toCents(dollars: number): number {
  return Math.round(dollars * 100)
}

/** Integer cents back to dollars for storage / display. */
export function fromCents(cents: number): number {
  return cents / 100
}

/**
 * Parse a dollars string ("12.50", "-4.25") to integer cents.
 * Returns null for empty input, non-numeric input, more than two
 * decimal places, or zero — every money input in this stage requires
 * a non-zero amount (positive for payouts/tips/incentives, non-zero
 * for adjustments). Callers enforce the sign they need.
 */
export function parseMoneyInput(value: string): number | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  if (!/^-?\d+(\.\d{1,2})?$/.test(trimmed)) return null
  const cents = Math.round(Number(trimmed) * 100)
  if (!Number.isFinite(cents) || cents === 0) return null
  return cents
}

// ------------------------------------------------- shared balance math ---

/** Payout statuses that commit funds (subtract from available). */
export const COMMITTED_PAYOUT_STATUSES: PayoutStatus[] = [
  'under_review',
  'processing',
  'paid_out',
]

/** Transaction types that return committed money to the driver. */
export const REFUND_TRANSACTION_TYPES = ['refunded', 'reversed']

interface BalanceParts {
  earningsCents: number
  adjustmentsCents: number
  committedCents: number
  refundedCents: number
}

function balanceFromParts(parts: BalanceParts): number {
  return (
    parts.earningsCents +
    parts.adjustmentsCents -
    parts.committedCents +
    parts.refundedCents
  )
}

/**
 * Load the raw rows for one driver's balance and reduce them to
 * cents. Used by loadDriverBalances() and availableBalanceFor().
 */
async function loadBalanceParts(driverId: string): Promise<BalanceParts> {
  const [
    { data: earnings, error: earningsError },
    { data: adjustments, error: adjError },
    { data: payouts, error: payoutsError },
  ] = await Promise.all([
    supabase.from('driver_earnings').select('amount').eq('driver_id', driverId),
    supabase
      .from('earnings_adjustments')
      .select('amount')
      .eq('driver_id', driverId),
    supabase.from('payouts').select('id,amount,status').eq('driver_id', driverId),
  ])
  if (earningsError) throw earningsError
  if (adjError) throw adjError
  if (payoutsError) throw payoutsError

  const committed = (payouts ?? []).filter((p) =>
    COMMITTED_PAYOUT_STATUSES.includes(p.status),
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
      .in('transaction_type', REFUND_TRANSACTION_TYPES)
    if (txError) throw txError
    refundedCents = (transactions ?? []).reduce(
      (s, t) => s + toCents(t.amount),
      0,
    )
  }

  return {
    earningsCents: (earnings ?? []).reduce((s, r) => s + toCents(r.amount), 0),
    adjustmentsCents: (adjustments ?? []).reduce(
      (s, r) => s + toCents(r.amount),
      0,
    ),
    committedCents: committed.reduce((s, p) => s + toCents(p.amount), 0),
    refundedCents,
  }
}

/** Resolve driver display names (driver_profiles → profiles). */
async function loadDriverNames(
  driverIds: string[],
): Promise<Map<string, { name: string; email: string | null }>> {
  const unique = [...new Set(driverIds.filter(Boolean))]
  if (unique.length === 0) return new Map()
  const { data: drivers, error } = await supabase
    .from('driver_profiles')
    .select('id,user_id')
    .in('id', unique)
  if (error) throw error
  const accounts = await loadProfilesById(
    (drivers ?? []).map((d) => d.user_id),
  )
  const byId = new Map<string, { name: string; email: string | null }>()
  for (const d of drivers ?? []) {
    const account = accounts.get(d.user_id)
    byId.set(d.id, {
      name: displayName(account, 'Unknown driver'),
      email: account?.email ?? null,
    })
  }
  return byId
}

// ------------------------------------------------------- driver balances -

export interface DriverBalance {
  driverId: string
  driverName: string
  driverEmail: string | null
  earningsTotalCents: number
  adjustmentsTotalCents: number
  committedCents: number
  refundedCents: number
  availableCents: number
}

/**
 * Every driver with their balance parts, sorted by driver name.
 * Drivers with no earnings, adjustments or payouts appear with
 * $0.00 everywhere — nothing is invented.
 */
export async function loadDriverBalances(): Promise<DriverBalance[]> {
  const { data: drivers, error } = await supabase
    .from('driver_profiles')
    .select('id,user_id')
    .order('created_at', { ascending: true })
  if (error) throw error
  const list = drivers ?? []
  if (list.length === 0) return []

  const accounts = await loadProfilesById(list.map((d) => d.user_id))
  const parts = await Promise.all(
    list.map((d) => loadBalanceParts(d.id)),
  )
  const balances: DriverBalance[] = list.map((d, i) => {
    const account = accounts.get(d.user_id)
    const p = parts[i]
    return {
      driverId: d.id,
      driverName: displayName(account, 'Unknown driver'),
      driverEmail: account?.email ?? null,
      earningsTotalCents: p.earningsCents,
      adjustmentsTotalCents: p.adjustmentsCents,
      committedCents: p.committedCents,
      refundedCents: p.refundedCents,
      availableCents: balanceFromParts(p),
    }
  })
  balances.sort((a, b) => a.driverName.localeCompare(b.driverName))
  return balances
}

/** Available balance in cents for one driver, same formula. */
export async function availableBalanceFor(driverId: string): Promise<number> {
  const parts = await loadBalanceParts(driverId)
  return balanceFromParts(parts)
}

// ------------------------------------------------------------- earnings ---

export interface EarningWithDriver {
  earning: DriverEarningRow
  driverName: string
  deliveryReference: string | null
}

export interface EarningFilter {
  /** Free text matched against driver name, delivery reference and
   *  description. */
  search?: string
  /** One earning_type, or 'all'. */
  type?: string
  /** Inclusive start date (YYYY-MM-DD). */
  from?: string
  /** Inclusive end date (YYYY-MM-DD). */
  to?: string
}

export const EARNING_TYPE_LABELS: Record<string, string> = {
  delivery: 'Delivery pay',
  tip: 'Tip',
  bonus: 'Bonus',
  incentive: 'Incentive',
  adjustment: 'Adjustment',
}

export function earningTypeLabel(type: string): string {
  return EARNING_TYPE_LABELS[type] ?? type
}

/** Earnings, newest first (first 100), with driver and delivery
 *  resolved. Search is applied client-side on the loaded page. */
export async function listEarnings(
  filters: EarningFilter = {},
): Promise<EarningWithDriver[]> {
  let query = supabase
    .from('driver_earnings')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(100)
  if (filters.type && filters.type !== 'all') {
    query = query.eq(
      'earning_type',
      filters.type as DriverEarningRow['earning_type'],
    )
  }
  if (filters.from) query = query.gte('created_at', `${filters.from}T00:00:00`)
  if (filters.to) query = query.lte('created_at', `${filters.to}T23:59:59`)
  const { data, error } = await query
  if (error) throw error
  const rows = (data ?? []) as DriverEarningRow[]
  if (rows.length === 0) return []

  const names = await loadDriverNames(rows.map((r) => r.driver_id))
  const deliveryIds = [
    ...new Set(rows.map((r) => r.delivery_id).filter((id): id is string => Boolean(id))),
  ]
  let referenceById = new Map<string, string>()
  if (deliveryIds.length > 0) {
    const { data: deliveries, error: deliveryError } = await supabase
      .from('deliveries')
      .select('id,reference_number')
      .in('id', deliveryIds)
    if (deliveryError) throw deliveryError
    referenceById = new Map(
      (deliveries ?? []).map((d) => [d.id, d.reference_number]),
    )
  }

  let items = rows.map((earning) => ({
    earning,
    driverName: names.get(earning.driver_id)?.name ?? 'Unknown driver',
    deliveryReference: earning.delivery_id
      ? (referenceById.get(earning.delivery_id) ?? null)
      : null,
  }))
  const search = filters.search?.trim().toLowerCase()
  if (search) {
    items = items.filter((item) => {
      const haystack = [
        item.driverName,
        item.deliveryReference ?? '',
        item.earning.description ?? '',
        earningTypeLabel(item.earning.earning_type),
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(search)
    })
  }
  return items
}

/** All earnings for one driver, newest first (adjustment form). */
export async function listEarningsForDriver(
  driverId: string,
): Promise<EarningWithDriver[]> {
  const { data, error } = await supabase
    .from('driver_earnings')
    .select('*')
    .eq('driver_id', driverId)
    .order('created_at', { ascending: false })
    .limit(100)
  if (error) throw error
  const rows = (data ?? []) as DriverEarningRow[]
  if (rows.length === 0) return []
  const names = await loadDriverNames([driverId])
  const deliveryIds = [
    ...new Set(rows.map((r) => r.delivery_id).filter((id): id is string => Boolean(id))),
  ]
  let referenceById = new Map<string, string>()
  if (deliveryIds.length > 0) {
    const { data: deliveries, error: deliveryError } = await supabase
      .from('deliveries')
      .select('id,reference_number')
      .in('id', deliveryIds)
    if (deliveryError) throw deliveryError
    referenceById = new Map(
      (deliveries ?? []).map((d) => [d.id, d.reference_number]),
    )
  }
  return rows.map((earning) => ({
    earning,
    driverName: names.get(driverId)?.name ?? 'Unknown driver',
    deliveryReference: earning.delivery_id
      ? (referenceById.get(earning.delivery_id) ?? null)
      : null,
  }))
}

// ----------------------------------------------------------- adjustments ---

export interface AdjustmentWithDriver {
  adjustment: EarningsAdjustmentRow
  driverName: string
  /** The admin who recorded it, or null when unresolvable. */
  createdByName: string | null
}

export interface AdjustmentFilter {
  /** Free text matched against driver name, reason and recorder. */
  search?: string
  /** Inclusive start date (YYYY-MM-DD). */
  from?: string
  /** Inclusive end date (YYYY-MM-DD). */
  to?: string
}

/** Adjustments, newest first (first 100). Search is client-side. */
export async function listAdjustments(
  filters: AdjustmentFilter = {},
): Promise<AdjustmentWithDriver[]> {
  let query = supabase
    .from('earnings_adjustments')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(100)
  if (filters.from) query = query.gte('created_at', `${filters.from}T00:00:00`)
  if (filters.to) query = query.lte('created_at', `${filters.to}T23:59:59`)
  const { data, error } = await query
  if (error) throw error
  const rows = (data ?? []) as EarningsAdjustmentRow[]
  if (rows.length === 0) return []

  const [names, creators] = await Promise.all([
    loadDriverNames(rows.map((r) => r.driver_id)),
    loadProfilesById(
      rows.map((r) => r.created_by).filter((id): id is string => Boolean(id)),
    ),
  ])
  let items = rows.map((adjustment) => ({
    adjustment,
    driverName: names.get(adjustment.driver_id)?.name ?? 'Unknown driver',
    createdByName: adjustment.created_by
      ? displayName(creators.get(adjustment.created_by), 'Unknown')
      : null,
  }))
  const search = filters.search?.trim().toLowerCase()
  if (search) {
    items = items.filter((item) => {
      const haystack = [
        item.driverName,
        item.adjustment.reason,
        item.createdByName ?? '',
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(search)
    })
  }
  return items
}

/**
 * Add an earnings adjustment for a driver. Positive adds money, a
 * negative amount deducts it — but a deduction may never drive the
 * driver's available balance below zero. Requires earnings.adjust.
 * The row is append-only: there is no edit or delete.
 */
export async function addAdjustment(input: {
  driverId: string
  earningId: string | null
  amountCents: number
  reason: string
}): Promise<void> {
  const reason = input.reason.trim()
  if (input.amountCents === 0) {
    throw new Error('Enter an amount other than $0.00.')
  }
  if (!reason) {
    throw new Error('A reason is required for an adjustment.')
  }
  await requirePermission('earnings.adjust')

  if (input.amountCents < 0) {
    const available = await availableBalanceFor(input.driverId)
    if (available + input.amountCents < 0) {
      throw new Error(
        'That deduction is more than this driver has available, so it would take their balance below $0.00. Enter a smaller deduction.',
      )
    }
  }

  const adminId = await currentAdminId()
  const { error } = await supabase.from('earnings_adjustments').insert({
    earning_id: input.earningId,
    driver_id: input.driverId,
    amount: fromCents(input.amountCents),
    reason,
    created_by: adminId,
  })
  if (error) throw error

  try {
    await writeAudit(
      'earnings.adjust',
      input.earningId ? 'driver_earning' : 'driver_profile',
      input.earningId ?? input.driverId,
      null,
      {
        driver_id: input.driverId,
        earning_id: input.earningId,
        amount_cents: input.amountCents,
        reason,
      } as unknown as Json,
      reason,
    )
  } catch {
    throw auditFailedError()
  }
}

// ------------------------------------------------- record delivery pay ----

export interface UnrecordedDelivery {
  delivery: DeliveryRow
  /** Null when no driver accepted it — earnings cannot be recorded. */
  driverId: string | null
  driverName: string | null
  assignmentId: string | null
}

/**
 * Delivered deliveries with no driver_earnings row at all, oldest
 * first. For each, the latest assignment with status 'accepted' or
 * 'completed' names the driver; deliveries with no accepted driver
 * are included with driverName null and cannot be recorded.
 */
export async function listUnrecordedDeliveries(): Promise<
  UnrecordedDelivery[]
> {
  const { data: deliveries, error } = await supabase
    .from('deliveries')
    .select('*')
    .eq('status', 'delivered')
    .order('created_at', { ascending: true })
    .limit(100)
  if (error) throw error
  const list = (deliveries ?? []) as DeliveryRow[]
  if (list.length === 0) return []

  const { data: earnings, error: earningsError } = await supabase
    .from('driver_earnings')
    .select('delivery_id')
    .in(
      'delivery_id',
      list.map((d) => d.id),
    )
  if (earningsError) throw earningsError
  const recorded = new Set(
    (earnings ?? []).map((e) => e.delivery_id).filter(Boolean),
  )
  const unrecorded = list.filter((d) => !recorded.has(d.id))
  if (unrecorded.length === 0) return []

  const { data: assignments, error: assignmentError } = await supabase
    .from('delivery_assignments')
    .select('*')
    .in(
      'delivery_id',
      unrecorded.map((d) => d.id),
    )
    .in('status', ['accepted', 'completed'])
    .order('assigned_at', { ascending: false })
  if (assignmentError) throw assignmentError
  const latestByDelivery = new Map<string, DeliveryAssignmentRow>()
  for (const a of (assignments ?? []) as DeliveryAssignmentRow[]) {
    if (!latestByDelivery.has(a.delivery_id)) {
      latestByDelivery.set(a.delivery_id, a)
    }
  }
  const names = await loadDriverNames(
    [...latestByDelivery.values()].map((a) => a.driver_id),
  )
  return unrecorded.map((delivery) => {
    const assignment = latestByDelivery.get(delivery.id)
    return {
      delivery,
      driverId: assignment?.driver_id ?? null,
      driverName: assignment
        ? (names.get(assignment.driver_id)?.name ?? 'Unknown driver')
        : null,
      assignmentId: assignment?.id ?? null,
    }
  })
}

/**
 * Record delivery pay for a delivered delivery. The base amount
 * comes from the delivery's own driver_compensation — never from
 * user input. A 'delivery' row is inserted, plus a 'tip' row when
 * tipCents > 0 and an 'incentive' row when incentiveCents > 0.
 * Requires earnings.manage.
 *
 * The duplicate guard is per earning type: re-running the form after
 * a partly-saved record only inserts the types that are still
 * missing. When every requested type is already recorded, this
 * refuses in plain language. If an insert fails after earlier rows
 * succeeded, the error says exactly which rows were recorded and
 * that re-running the form adds only the missing ones.
 */
export async function recordDeliveryEarnings(input: {
  deliveryId: string
  assignmentId: string
  driverId: string
  tipCents: number
  incentiveCents: number
}): Promise<void> {
  await requirePermission('earnings.manage')

  const { data: delivery, error } = await supabase
    .from('deliveries')
    .select('*')
    .eq('id', input.deliveryId)
    .single()
  if (error) throw error
  if (delivery.status !== 'delivered') {
    throw new Error(
      `Earnings can only be recorded for a delivered delivery. ${delivery.reference_number} is ${delivery.status.replace(/_/g, ' ')}.`,
    )
  }

  const { data: assignment, error: assignmentError } = await supabase
    .from('delivery_assignments')
    .select('*')
    .eq('id', input.assignmentId)
    .single()
  if (assignmentError) throw assignmentError
  if (
    assignment.delivery_id !== input.deliveryId ||
    assignment.driver_id !== input.driverId ||
    !['accepted', 'completed'].includes(assignment.status)
  ) {
    throw new Error(
      'No accepted assignment exists for this delivery and driver, so earnings cannot be recorded for it.',
    )
  }

  const baseCents = toCents(delivery.driver_compensation)
  const requested: Array<{
    type: 'delivery' | 'tip' | 'incentive'
    cents: number
    description: string
  }> = [
    {
      type: 'delivery',
      cents: baseCents,
      description: `Delivery pay — ${delivery.reference_number}`,
    },
  ]
  if (input.tipCents > 0) {
    requested.push({
      type: 'tip',
      cents: input.tipCents,
      description: `Tip — ${delivery.reference_number}`,
    })
  }
  if (input.incentiveCents > 0) {
    requested.push({
      type: 'incentive',
      cents: input.incentiveCents,
      description: `Incentive — ${delivery.reference_number}`,
    })
  }

  const { data: existing, error: existingError } = await supabase
    .from('driver_earnings')
    .select('earning_type')
    .eq('delivery_id', input.deliveryId)
  if (existingError) throw existingError
  const haveTypes = new Set((existing ?? []).map((e) => e.earning_type))
  // A $0.00 row records nothing — drop zero-amount rows before the
  // duplicate check, and refuse when nothing at all is left to
  // record (e.g. a delivery with $0.00 compensation and no tip or
  // incentive entered).
  const nonZero = requested.filter((r) => r.cents > 0)
  if (nonZero.length === 0) {
    throw new Error(
      'Nothing to record — the delivery pay is $0.00 and no tip or incentive was entered.',
    )
  }
  const missing = nonZero.filter((r) => !haveTypes.has(r.type))
  if (missing.length === 0) {
    throw new Error(
      `Earnings have already been recorded for delivery ${delivery.reference_number}.`,
    )
  }

  const recorded: string[] = []
  for (const row of missing) {
    const { error: insertError } = await supabase
      .from('driver_earnings')
      .insert({
        driver_id: input.driverId,
        delivery_id: input.deliveryId,
        assignment_id: input.assignmentId,
        amount: fromCents(row.cents),
        earning_type: row.type,
        description: row.description,
        payout_id: null,
      })
    if (insertError) {
      if (recorded.length === 0) throw insertError
      throw new Error(
        `Only ${recorded.join(', ')} ${recorded.length === 1 ? 'was' : 'were'} recorded for delivery ${delivery.reference_number} — the rest could not be saved. Run the form again: only the missing rows will be added.`,
      )
    }
    recorded.push(
      row.type === 'delivery'
        ? `delivery pay ${moneyText(row.cents)}`
        : `${row.type} ${moneyText(row.cents)}`,
    )
  }

  try {
    await writeAudit(
      'earnings.record',
      'delivery',
      input.deliveryId,
      null,
      {
        reference_number: delivery.reference_number,
        driver_id: input.driverId,
        delivery_cents: missing.some((r) => r.type === 'delivery')
          ? baseCents
          : null,
        tip_cents: missing.some((r) => r.type === 'tip')
          ? input.tipCents
          : null,
        incentive_cents: missing.some((r) => r.type === 'incentive')
          ? input.incentiveCents
          : null,
      } as unknown as Json,
      null,
    )
  } catch {
    throw auditFailedError()
  }
}

function moneyText(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`
}

// --------------------------------------------------------------- payouts ---

export interface PayoutWithDriver {
  payout: PayoutRow
  driverName: string
  /** The admin who processed it, or null. */
  processedByName: string | null
  transactions: PayoutTransactionRow[]
  refundedCents: number
  reversedCents: number
  /** Raw status, or Refunded / Reversed / Partially refunded. */
  displayStatus: string
  /** The delivery this payout pays for, resolved by
   *  resolvePayoutDeliveries() — payouts.delivery_id first, then the
   *  linked earnings rows. Null only when the payout is genuinely
   *  unlinked (an orphan created before the F5 guard). */
  deliveryReference: string | null
  deliveryId: string | null
}

export interface PayoutFilter {
  /** Free text matched against driver name. */
  search?: string
  /** One payout_status, or 'all'. */
  status?: string
  /** Inclusive start date (YYYY-MM-DD). */
  from?: string
  /** Inclusive end date (YYYY-MM-DD). */
  to?: string
}

export const PAYOUT_STATUS_LABELS: Record<PayoutStatus, string> = {
  under_review: 'Under review',
  processing: 'Processing',
  paid_out: 'Paid out',
}

export function payoutStatusLabel(status: PayoutStatus): string {
  return PAYOUT_STATUS_LABELS[status] ?? status
}

function transactionTotals(
  payout: PayoutRow,
  transactions: PayoutTransactionRow[],
): { refundedCents: number; reversedCents: number; displayStatus: string } {
  const refundedCents = transactions
    .filter((t) => t.transaction_type === 'refunded')
    .reduce((s, t) => s + toCents(t.amount), 0)
  const reversedCents = transactions
    .filter((t) => t.transaction_type === 'reversed')
    .reduce((s, t) => s + toCents(t.amount), 0)
  // The display status is derived from the ledger by the one shared
  // helper both sides use (src/lib/format.ts) — never from the
  // stored status alone.
  return {
    refundedCents,
    reversedCents,
    displayStatus: displayPayoutStatus(payout, transactions),
  }
}

/**
 * Resolve the delivery each payout pays for. Resolution order
 * (Stage 12 fix, item 19 — an orphan payout must never render
 * "Delivery: —" when a delivery exists):
 * 1. payouts.delivery_id directly (migration 0007, applied live).
 * 2. The payout's linked earnings rows (driver_earnings where
 *    payout_id = payout.id → delivery_id), for payouts created
 *    before the delivery link was written.
 * A payout with neither is genuinely unlinked (an orphan created
 * before the F5 guard) and resolves to null.
 */
export async function resolvePayoutDeliveries(
  payoutIds: string[],
): Promise<
  Map<string, { deliveryId: string | null; reference: string | null }>
> {
  const result = new Map<
    string,
    { deliveryId: string | null; reference: string | null }
  >()
  const unique = [...new Set(payoutIds.filter(Boolean))]
  if (unique.length === 0) return result
  const deliveryIdByPayout = new Map<string, string>()
  // (1) Direct link first.
  const { data: payoutRows, error: payoutError } = await supabase
    .from('payouts')
    .select('id,delivery_id')
    .in('id', unique)
  if (payoutError) {
    // Pre-0007 database: the delivery_id column does not exist yet.
    // Fall through to the earnings link only.
    if (!isMissingDeliveryIdColumn(payoutError)) throw payoutError
  } else {
    for (const row of payoutRows ?? []) {
      if (row.delivery_id) deliveryIdByPayout.set(row.id, row.delivery_id)
    }
  }
  // (2) Earnings link for payouts with no direct delivery_id.
  const unresolved = unique.filter((id) => !deliveryIdByPayout.has(id))
  if (unresolved.length > 0) {
    const { data: earnings, error } = await supabase
      .from('driver_earnings')
      .select('payout_id,delivery_id')
      .in('payout_id', unresolved)
    if (error) throw error
    for (const e of earnings ?? []) {
      if (e.payout_id && e.delivery_id && !deliveryIdByPayout.has(e.payout_id)) {
        deliveryIdByPayout.set(e.payout_id, e.delivery_id)
      }
    }
  }
  let referenceById = new Map<string, string>()
  if (deliveryIdByPayout.size > 0) {
    const { data: deliveries, error: deliveryError } = await supabase
      .from('deliveries')
      .select('id,reference_number')
      .in('id', [...deliveryIdByPayout.values()])
    if (deliveryError) throw deliveryError
    referenceById = new Map(
      (deliveries ?? []).map((d) => [d.id, d.reference_number]),
    )
  }
  for (const payoutId of unique) {
    const deliveryId = deliveryIdByPayout.get(payoutId) ?? null
    result.set(payoutId, {
      deliveryId,
      reference: deliveryId ? (referenceById.get(deliveryId) ?? null) : null,
    })
  }
  return result
}

/** True when a database error means the payouts.delivery_id column
 *  does not exist yet (migration 0007 not applied). */
function isMissingDeliveryIdColumn(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const message = String(
    (err as { message?: unknown }).message ?? '',
  )
  return message.includes('delivery_id') && message.includes('does not exist')
}

/** Attach transactions and derived status to payout rows. */
async function withTransactions(
  payouts: PayoutRow[],
  names: Map<string, { name: string; email: string | null }>,
): Promise<PayoutWithDriver[]> {
  if (payouts.length === 0) return []
  const { data: transactions, error } = await supabase
    .from('payout_transactions')
    .select('*')
    .in(
      'payout_id',
      payouts.map((p) => p.id),
    )
    .order('created_at', { ascending: true })
  if (error) throw error
  const txByPayout = new Map<string, PayoutTransactionRow[]>()
  for (const tx of (transactions ?? []) as PayoutTransactionRow[]) {
    const list = txByPayout.get(tx.payout_id) ?? []
    list.push(tx)
    txByPayout.set(tx.payout_id, list)
  }
  const processors = await loadProfilesById(
    payouts.map((p) => p.processed_by).filter((id): id is string => Boolean(id)),
  )
  const deliveries = await resolvePayoutDeliveries(payouts.map((p) => p.id))
  return payouts.map((payout) => {
    const txs = txByPayout.get(payout.id) ?? []
    const totals = transactionTotals(payout, txs)
    const delivery = deliveries.get(payout.id)
    return {
      payout,
      driverName: names.get(payout.driver_id)?.name ?? 'Unknown driver',
      processedByName: payout.processed_by
        ? displayName(processors.get(payout.processed_by), 'Unknown')
        : null,
      transactions: txs,
      refundedCents: totals.refundedCents,
      reversedCents: totals.reversedCents,
      displayStatus:
        totals.displayStatus || payoutStatusLabel(payout.status),
      deliveryReference: delivery?.reference ?? null,
      deliveryId: delivery?.deliveryId ?? null,
    }
  })
}

/** Payouts, newest first (first 100), with driver and transactions. */
export async function listPayouts(
  filters: PayoutFilter = {},
): Promise<PayoutWithDriver[]> {
  let query = supabase
    .from('payouts')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(100)
  if (filters.status && filters.status !== 'all') {
    query = query.eq('status', filters.status as PayoutStatus)
  }
  if (filters.from) query = query.gte('created_at', `${filters.from}T00:00:00`)
  if (filters.to) query = query.lte('created_at', `${filters.to}T23:59:59`)
  const { data, error } = await query
  if (error) throw error
  const rows = (data ?? []) as PayoutRow[]
  if (rows.length === 0) return []

  const names = await loadDriverNames(rows.map((r) => r.driver_id))
  let items = await withTransactions(rows, names)
  const search = filters.search?.trim().toLowerCase()
  if (search) {
    items = items.filter((item) =>
      [item.driverName, item.deliveryReference ?? '']
        .join(' ')
        .toLowerCase()
        .includes(search),
    )
  }
  return items
}

export interface PayoutDetail {
  payout: PayoutRow
  driverName: string
  driverEmail: string | null
  /** The admin who processed it, or null. */
  processedByName: string | null
  transactions: PayoutTransactionRow[]
  refundedCents: number
  reversedCents: number
  displayStatus: string
  /** The driver's current available balance, in cents. */
  availableCents: number
  /** The delivery this payout pays for (via linked earnings). */
  deliveryReference: string | null
  deliveryId: string | null
  /** The driver's bank name, or null when no payment details are
   *  on file (or the payout setup has not been applied yet). */
  bankName: string | null
  /** Last 4 digits of the driver's account number, or null. The
   *  full account number and the routing number are never returned
   *  here and never shown. */
  accountLast4: string | null
}

/** One payout with its ledger, derived status, delivery and the
 *  driver's current available balance. */
export async function loadPayoutDetail(
  payoutId: string,
): Promise<PayoutDetail> {
  const { data: payout, error } = await supabase
    .from('payouts')
    .select('*')
    .eq('id', payoutId)
    .single()
  if (error) throw error

  const [names, accounts, detail] = await Promise.all([
    loadDriverNames([payout.driver_id]),
    loadProfilesById(
      [payout.processed_by].filter((id): id is string => Boolean(id)),
    ),
    (async () => {
      const { data: transactions, error: txError } = await supabase
        .from('payout_transactions')
        .select('*')
        .eq('payout_id', payoutId)
        .order('created_at', { ascending: true })
      if (txError) throw txError
      return (transactions ?? []) as PayoutTransactionRow[]
    })(),
  ])
  const totals = transactionTotals(payout, detail)
  const availableCents = await availableBalanceFor(payout.driver_id)
  const deliveries = await resolvePayoutDeliveries([payoutId])
  const delivery = deliveries.get(payoutId)
  const bank = await loadPayoutAccountDisplay(payout.driver_id)
  return {
    payout,
    driverName: names.get(payout.driver_id)?.name ?? 'Unknown driver',
    driverEmail: names.get(payout.driver_id)?.email ?? null,
    processedByName: payout.processed_by
      ? displayName(accounts.get(payout.processed_by), 'Unknown')
      : null,
    transactions: detail,
    refundedCents: totals.refundedCents,
    reversedCents: totals.reversedCents,
    displayStatus:
      totals.displayStatus || payoutStatusLabel(payout.status),
    availableCents,
    deliveryReference: delivery?.reference ?? null,
    deliveryId: delivery?.deliveryId ?? null,
    bankName: bank?.bankName ?? null,
    accountLast4: bank?.accountLast4 ?? null,
  }
}

/**
 * The driver's bank name + account last 4, for display on payout
 * pages and the dashboard. Returns null when no payment details are
 * on file OR when the payout setup (migration 0007) has not been
 * applied yet — a missing table is not an error here. The full
 * account number and the routing number are never returned.
 *
 * Stage 12 fix (D2.7): this reads through masked_payout_account()
 * (migration 0012, a SECURITY DEFINER function returning bank name
 * + last 4 only) instead of selecting the raw driver_payout_accounts
 * table — an admin REST SELECT on that table no longer returns full
 * numbers at all. Deploy with migration 0012: until it is applied
 * the function does not exist and this returns null (the bank
 * display shows nothing rather than leaking numbers).
 */
export async function loadPayoutAccountDisplay(
  driverId: string,
): Promise<{ bankName: string; accountLast4: string } | null> {
  const { data, error } = await supabase
    .rpc('masked_payout_account', { p_driver_id: driverId })
    .maybeSingle()
  if (error) {
    if (isMissingMaskedAccountFunction(error)) return null
    throw error
  }
  if (!data) return null
  return { bankName: data.bank_name, accountLast4: data.account_last4 }
}

/** True when a database error means masked_payout_account() does
 *  not exist yet (migration 0012 not applied). */
function isMissingMaskedAccountFunction(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const record = err as { code?: unknown; message?: unknown }
  if (record.code === 'PGRST202') return true
  const message = String(record.message ?? '')
  return (
    message.includes('masked_payout_account') &&
    (message.includes('does not exist') ||
      message.includes('Could not find the function'))
  )
}

/** Payouts under review, newest first, with delivery and bank
 *  details — the Super Admin dashboard section. */
export interface PayoutUnderReview {
  payout: PayoutWithDriver
  bankName: string | null
  accountLast4: string | null
}

export async function loadPayoutsUnderReview(): Promise<
  PayoutUnderReview[]
> {
  const items = await listPayouts({ status: 'under_review' })
  if (items.length === 0) return []
  const banks = await Promise.all(
    items.map((item) =>
      loadPayoutAccountDisplay(item.payout.driver_id),
    ),
  )
  return items.map((payout, i) => ({
    payout,
    bankName: banks[i]?.bankName ?? null,
    accountLast4: banks[i]?.accountLast4 ?? null,
  }))
}

/** Insert one payout_transactions row. Amounts are always positive. */
async function insertTransaction(
  payoutId: string,
  type: string,
  amountCents: number,
  reference: string | null,
): Promise<void> {
  const { error } = await supabase.from('payout_transactions').insert({
    payout_id: payoutId,
    transaction_type: type,
    amount: fromCents(amountCents),
    reference,
  })
  if (error) throw error
}

/**
 * Approve a delivered delivery and create its payout. Called from
 * the proof-review page (TrackingDetail) after the proof photos
 * have been checked. Requires payouts.process (checked FIRST — the
 * payout insert is RLS-gated on it).
 *
 * In order:
 * (a) the delivery must be 'delivered';
 * (b) earnings must already be recorded for it ("record earnings
 *     first" — earnings recording stays the Stage 9 flow);
 * (c) no payout may already exist for it — checked BOTH on the
 *     payouts table itself (payouts.delivery_id, migration 0007)
 *     AND via the linked earnings' payout_id, so an orphan payout
 *     (a payout row created without its earnings link, Stage 12
 *     live test F5.2) is seen too. A refused second approval writes
 *     one audit row (delivery.approve_refused) so the attempt
 *     leaves a trace;
 * (d) ONE payout row is created in state 'under_review', amount =
 *     the delivery's driver_earnings + adjustments linked to those
 *     earnings, in integer cents, with delivery_id set on the row;
 * (e) payout_id is set on those earnings rows (the per-delivery
 *     link);
 * (f) a delivery_events row records the approval, so the timeline
 *     shows it;
 * (g) one audit row (delivery.approve);
 * (h) a 'created' payout_transactions ledger row.
 *
 * BEFORE MIGRATION 0007 IS APPLIED the live database has no
 * 'under_review' enum value and no admin UPDATE policy on
 * driver_earnings, so step (d) or (e) fails at the database. That
 * is reported in plain language ("the payout setup hasn't been
 * applied yet") and the error says exactly which steps did and did
 * not happen — the payout is never silently half-created.
 */
export async function approveDelivery(
  deliveryId: string,
): Promise<{ payoutId: string; amountCents: number }> {
  await requirePermission('payouts.process')

  const { data: delivery, error } = await supabase
    .from('deliveries')
    .select('*')
    .eq('id', deliveryId)
    .single()
  if (error) throw error
  if (delivery.status !== 'delivered') {
    throw new Error(
      `Only a delivered delivery can be approved. ${delivery.reference_number} is ${delivery.status.replace(/_/g, ' ')}.`,
    )
  }

  const { data: earnings, error: earningsError } = await supabase
    .from('driver_earnings')
    .select('*')
    .eq('delivery_id', deliveryId)
  if (earningsError) throw earningsError
  const earningRows = (earnings ?? []) as DriverEarningRow[]
  if (earningRows.length === 0) {
    throw new Error(
      `No earnings have been recorded for delivery ${delivery.reference_number} yet — record earnings first, then approve the delivery.`,
    )
  }
  const driverId = earningRows[0].driver_id
  // (c) Duplicate guard — on the payout table itself AND on the
  // linked earnings. The payouts-table check is what sees an orphan
  // payout: a payout row created for this delivery whose earnings
  // link failed (Stage 12 live test F5.2 proved the old
  // earnings-only guard could not see it, so a second payout was
  // created). Pre-0007 databases have no delivery_id column; a
  // missing-column error here falls back to the earnings check.
  const { data: existingPayouts, error: existingError } = await supabase
    .from('payouts')
    .select('id')
    .eq('delivery_id', deliveryId)
    .limit(1)
  if (existingError && !isMissingDeliveryIdColumn(existingError)) {
    throw existingError
  }
  const alreadyHasPayout =
    (existingPayouts ?? []).length > 0 ||
    earningRows.some((e) => e.payout_id)
  if (alreadyHasPayout) {
    const existingPayoutId =
      (existingPayouts ?? [])[0]?.id ??
      earningRows.find((e) => e.payout_id)?.payout_id ??
      null
    const refusalMessage =
      `Delivery ${delivery.reference_number} already has a payout — it was approved before. Open the payout from the Earnings page to review it.`
    // A refused second approval leaves a trace (Stage 12, item 23):
    // one audit row recording the attempt. If that write fails, the
    // refusal itself still stands — the error says the attempt
    // could not be recorded.
    try {
      await writeAudit(
        'delivery.approve_refused',
        'delivery',
        deliveryId,
        { status: 'delivered', payout_id: existingPayoutId },
        { status: 'delivered', payout_id: existingPayoutId },
        'Second approval refused — a payout already exists for this delivery.',
      )
    } catch {
      throw new Error(
        `${refusalMessage} The refused attempt could not be recorded in the audit log — tell the operations team.`,
      )
    }
    throw new Error(refusalMessage)
  }

  const earningIds = earningRows.map((e) => e.id)
  const { data: adjustments, error: adjError } = await supabase
    .from('earnings_adjustments')
    .select('amount')
    .in('earning_id', earningIds)
  if (adjError) throw adjError
  const amountCents =
    earningRows.reduce((s, e) => s + toCents(e.amount), 0) +
    (adjustments ?? []).reduce((s, a) => s + toCents(a.amount), 0)
  if (amountCents <= 0) {
    throw new Error(
      `Delivery ${delivery.reference_number} has no payable amount — its earnings and adjustments add up to $0.00 or less.`,
    )
  }

  // (d) Create the payout in state 'under_review', with delivery_id
  // set on the row (migration 0007) so the payout's delivery is a
  // direct link, not only a lookup through its earnings rows.
  const { data: payout, error: payoutError } = await supabase
    .from('payouts')
    .insert({
      driver_id: driverId,
      delivery_id: deliveryId,
      amount: fromCents(amountCents),
      status: 'under_review',
      period_start: null,
      period_end: null,
      processed_by: null,
      processed_at: null,
      failure_reason: null,
    })
    .select()
    .single()
  if (payoutError) {
    if (isPayoutSetupError(payoutError)) {
      throw new Error(
        `Delivery ${delivery.reference_number} could not be approved — the payout setup hasn't been applied yet (migration 0007). No payout was created. Apply migration 0007, then approve the delivery again.`,
      )
    }
    throw payoutError
  }

  // (e) Link the earnings to the payout. This needs the admin UPDATE
  // policy + trigger guard from migration 0007; until then RLS
  // refuses it and the error below says exactly that.
  const { error: linkError } = await supabase
    .from('driver_earnings')
    .update({ payout_id: payout.id })
    .eq('delivery_id', deliveryId)
    .is('payout_id', null)
  if (linkError) {
    throw new Error(
      `The payout of ${moneyText(amountCents)} for delivery ${delivery.reference_number} was created and is under review, but its earnings could not be linked to it — the payout setup hasn't been applied yet (migration 0007). Apply migration 0007, then check the Payouts tab before approving anything else — do not approve this delivery again, or a second payout will be created.`,
    )
  }

  // (f) Record the approval in the delivery timeline.
  const { data: assignment } = await supabase
    .from('delivery_assignments')
    .select('id')
    .eq('delivery_id', deliveryId)
    .eq('driver_id', driverId)
    .in('status', ['accepted', 'completed'])
    .order('assigned_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  const { error: eventError } = await supabase
    .from('delivery_events')
    .insert({
      delivery_id: deliveryId,
      assignment_id: assignment?.id ?? null,
      driver_id: driverId,
      event_type: 'delivered',
      status_after: 'delivered',
      note: 'Delivery approved — payout under review',
    })
  if (eventError) {
    throw new Error(
      `The payout of ${moneyText(amountCents)} for delivery ${delivery.reference_number} was created and is under review and its earnings are linked, but the approval could not be recorded in the delivery timeline. Open the payout from the Earnings page to review it.`,
    )
  }

  // (g) One audit row.
  try {
    await writeAudit(
      'delivery.approve',
      'delivery',
      deliveryId,
      { status: 'delivered', payout_id: null },
      {
        status: 'delivered',
        payout_id: payout.id,
        amount_cents: amountCents,
      },
      null,
    )
  } catch {
    throw auditFailedError()
  }

  // (h) 'created' ledger row.
  try {
    await insertTransaction(
      payout.id,
      'created',
      amountCents,
      `Delivery ${delivery.reference_number}`,
    )
  } catch {
    throw new Error(
      `The payout of ${moneyText(amountCents)} for delivery ${delivery.reference_number} was created and is under review, its earnings are linked and the approval is recorded, but its 'created' ledger entry could not be saved. Open the payout to check its ledger.`,
    )
  }

  return { payoutId: payout.id, amountCents }
}

/**
 * True when a database error means the payout setup (migration
 * 0007) has not been applied yet: the 'under_review' enum value
 * does not exist, or the payouts table rejects the write. The raw
 * error is technical, so callers throw a plain-language message
 * instead.
 */
function isPayoutSetupError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const message = String(
    (err as { message?: unknown }).message ?? '',
  ).toLowerCase()
  return (
    message.includes('invalid input value for enum') ||
    message.includes('payout_status') ||
    isMissingTableError(err) ||
    isMissingDeliveryIdColumn(err)
  )
}

/** Load one payout row, or throw when it does not exist. */
async function loadPayoutRow(payoutId: string): Promise<PayoutRow> {
  const { data, error } = await supabase
    .from('payouts')
    .select('*')
    .eq('id', payoutId)
    .single()
  if (error) throw error
  return data
}

/**
 * Approve a payout: under_review → processing. Only a Super Admin
 * may do this — requires payouts.approve, checked FIRST. (RLS on
 * payouts still requires payouts.process for the UPDATE, so in
 * practice an approver needs both; Super Admin has both. A Finance
 * Manager has payouts.process but NOT payouts.approve, so they
 * cannot approve or mark paid out.) One audit row (payouts.approve).
 * No money moves and no ledger row is written for this step.
 */
export async function approvePayout(payoutId: string): Promise<void> {
  await requirePermission('payouts.approve')
  const payout = await loadPayoutRow(payoutId)
  if (payout.status !== 'under_review') {
    throw new Error(
      `Only a payout under review can be approved. This payout is ${payoutStatusLabel(payout.status).toLowerCase()}.`,
    )
  }
  const { error } = await supabase
    .from('payouts')
    .update({ status: 'processing' })
    .eq('id', payoutId)
  if (error) throw error
  try {
    await writeAudit(
      'payouts.approve',
      'payouts',
      payoutId,
      { status: 'under_review' },
      { status: 'processing' },
      null,
    )
  } catch {
    throw auditFailedError()
  }
}

/**
 * Mark a processing payout paid out. Sets processed_by/at and
 * writes a 'paid' ledger entry. Only a Super Admin may do this —
 * requires payouts.approve, checked FIRST (see approvePayout for
 * why payouts.process is also needed in practice). One audit row
 * (payouts.paid_out). No money is sent from here — this records
 * that the money was sent.
 */
export async function markPayoutPaidOut(
  payoutId: string,
  stellar?: { hash: string; asset: string; destination: string },
): Promise<void> {
  await requirePermission('payouts.approve')
  const adminId = await currentAdminId()
  const payout = await loadPayoutRow(payoutId)
  if (payout.status !== 'processing') {
    throw new Error(
      `Only a processing payout can be marked paid out. This payout is ${payoutStatusLabel(payout.status).toLowerCase()}.`,
    )
  }
  const { error } = await supabase
    .from('payouts')
    .update({
      status: 'paid_out',
      processed_by: adminId,
      processed_at: new Date().toISOString(),
    })
    .eq('id', payoutId)
  if (error) throw error

  try {
    await insertTransaction(
      payoutId,
      'paid',
      toCents(payout.amount),
      stellar ? `stellar:testnet:${stellar.asset}:${stellar.hash}` : null,
    )
    if (stellar) {
      // Best-effort evidence columns (migration 0029); ledger
      // reference above is the durable record either way.
      await supabase
        .from('payouts')
        .update({
          stellar_tx_hash: stellar.hash,
          stellar_asset: stellar.asset,
          stellar_destination: stellar.destination,
        } as never)
        .eq('id', payoutId)
    }
  } catch {
    throw new Error(
      'The payout was marked paid out, but its ledger entry could not be saved. Open the payout to check its ledger.',
    )
  }

  try {
    await writeAudit(
      'payouts.paid_out',
      'payouts',
      payoutId,
      { status: 'processing' },
      { status: 'paid_out' },
      null,
    )
  } catch {
    throw auditFailedError()
  }
}

/**
 * Mark a processing payout failed: it RETURNS to under_review with
 * the failure reason stored, and a 'failed' ledger row is written.
 * There is no 'failed' payout state — the three visible states
 * (under review, processing, paid out) are the only states, so a
 * payout that cannot be paid goes back to under review to be
 * checked again. Only a Super Admin may do this — requires
 * payouts.approve, checked FIRST (see approvePayout). One audit row
 * (payouts.failed).
 */
export async function markPayoutFailed(
  payoutId: string,
  reason: string,
): Promise<void> {
  const trimmedReason = reason.trim()
  if (!trimmedReason) {
    throw new Error('A reason is required to mark a payout failed.')
  }
  await requirePermission('payouts.approve')
  const payout = await loadPayoutRow(payoutId)
  if (payout.status !== 'processing') {
    throw new Error(
      `Only a processing payout can be marked failed. This payout is ${payoutStatusLabel(payout.status).toLowerCase()}.`,
    )
  }
  const { error } = await supabase
    .from('payouts')
    .update({
      status: 'under_review',
      failure_reason: trimmedReason,
    })
    .eq('id', payoutId)
  if (error) throw error

  try {
    await insertTransaction(
      payoutId,
      'failed',
      toCents(payout.amount),
      trimmedReason,
    )
  } catch {
    throw new Error(
      'The payout was returned to under review, but its ledger entry could not be saved. Open the payout to check its ledger.',
    )
  }

  try {
    await writeAudit(
      'payouts.failed',
      'payouts',
      payoutId,
      { status: 'processing' },
      { status: 'under_review' },
      trimmedReason,
    )
  } catch {
    throw auditFailedError()
  }
}

/**
 * Record a refund against a paid out payout. The refunded amount is
 * added back to the driver's available balance by the formula — no
 * earnings adjustment is created for refunds. Requires
 * payouts.process.
 */
export async function refundPayout(
  payoutId: string,
  amountCents: number,
  reason: string,
): Promise<void> {
  const trimmedReason = reason.trim()
  if (amountCents <= 0) {
    throw new Error('Enter a refund amount greater than $0.00.')
  }
  if (!trimmedReason) {
    throw new Error('A reason is required to record a refund.')
  }
  await requirePermission('payouts.process')
  const detail = await loadPayoutDetail(payoutId)
  const { payout } = detail
  if (payout.status !== 'paid_out') {
    throw new Error(
      `Only a paid out payout can be refunded. This payout is ${payoutStatusLabel(payout.status).toLowerCase()}.`,
    )
  }
  const remaining =
    toCents(payout.amount) - detail.refundedCents - detail.reversedCents
  if (amountCents > remaining) {
    throw new Error(
      `That refund is more than the ${moneyText(remaining)} left to refund on this payout.`,
    )
  }
  await insertTransaction(payoutId, 'refunded', amountCents, trimmedReason)
  try {
    await writeAudit(
      'payouts.refund',
      'payouts',
      payoutId,
      { refunded_cents: detail.refundedCents },
      { refunded_cents: detail.refundedCents + amountCents },
      trimmedReason,
    )
  } catch {
    throw auditFailedError()
  }
}

/**
 * Reverse the remainder of a paid out payout. The reversed amount is
 * added back to the driver's available balance by the formula — no
 * earnings adjustment is created. Requires payouts.process.
 */
export async function reversePayout(
  payoutId: string,
  reason: string,
): Promise<void> {
  const trimmedReason = reason.trim()
  if (!trimmedReason) {
    throw new Error('A reason is required to record a reversal.')
  }
  await requirePermission('payouts.process')
  const detail = await loadPayoutDetail(payoutId)
  const { payout } = detail
  if (payout.status !== 'paid_out') {
    throw new Error(
      `Only a paid out payout can be reversed. This payout is ${payoutStatusLabel(payout.status).toLowerCase()}.`,
    )
  }
  const remaining =
    toCents(payout.amount) - detail.refundedCents - detail.reversedCents
  if (remaining <= 0) {
    throw new Error(
      'There is nothing left to reverse on this payout — it has already been fully refunded or reversed.',
    )
  }
  await insertTransaction(payoutId, 'reversed', remaining, trimmedReason)
  try {
    await writeAudit(
      'payouts.reverse',
      'payouts',
      payoutId,
      { reversed_cents: detail.reversedCents },
      { reversed_cents: detail.reversedCents + remaining },
      trimmedReason,
    )
  } catch {
    throw auditFailedError()
  }
}

// ------------------------------------------------------------------ csv ----

/** Escape one CSV field: quote when it contains a comma, quote or
 *  newline, doubling internal quotes. */
function csvField(value: string | number): string {
  const text = String(value)
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}

/** Download rows as a CSV file in the browser. */
export function downloadCsv(
  filename: string,
  headers: string[],
  rows: (string | number)[][],
): void {
  const lines = [
    headers.map(csvField).join(','),
    ...rows.map((row) => row.map(csvField).join(',')),
  ]
  const blob = new Blob([lines.join('\r\n')], {
    type: 'text/csv;charset=utf-8',
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}
