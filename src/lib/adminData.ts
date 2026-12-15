// Stage 5 data layer — Super Admin Control Center.
//
// Every function here is scoped to the signed-in ADMIN: RLS lets any
// admin read the tables below, so the permission checks in this module
// are the only thing stopping (for example) a Driver Support admin
// from approving drivers. See the "drivers.approve gap" note below
// and docs/BACKEND.md — migration 0005 (applied live 2026-12-01)
// now moves that check into the database as well.
//
// RLS facts this module builds against (migrations 0002_rls.sql and
// 0004_functions.sql — see docs/BACKEND.md for the full table):
//
// * Admin SELECT policies use is_admin() on: profiles, driver_profiles,
//   driver_documents, driver_vehicles, driver_availability, deliveries,
//   delivery_items, delivery_assignments, delivery_events,
//   proof_of_delivery, driver_earnings, earnings_adjustments, payouts,
//   payout_transactions, driver_offers, offer_eligibility,
//   offer_responses, notifications, support_tickets, support_messages,
//   admin_roles, admin_permissions, audit_logs.
// * Admin UPDATE on driver_profiles is allowed for any admin; the
//   trigger guard_driver_profile_approval() lets admins change
//   status/approved_at/approved_by/rejection/suspension fields. The
//   check constraint requires approved_at IS NOT NULL when status =
//   'approved' — every approve update sets approved_at in the same
//   update. There is no deactivation_reason column: a deactivation
//   reason lives only in the audit row. Contact / licence edits are
//   additionally guarded by migration 0015 (drivers.approve, or the
//   driver themself) — see updateDriverContact().
// * Admin UPDATE on driver_documents is allowed for any admin; the
//   trigger guard_document_review() lets admins change
//   status/reviewed_by/reviewed_at/review_note.
// * admin_roles and admin_permissions writes require the
//   roles.manage permission (RLS policy). audit_logs INSERT requires
//   is_admin() (migration 0010 — a plain signed-in user can no
//   longer insert audit rows).
// * Audit rows are written with supabase.rpc('audit_action', ...),
//   which inserts with actor_id = auth.uid() server-side. Every
//   sensitive admin action in this module writes one; if the audit
//   write fails after the update succeeded, the function throws an
//   error saying the action was saved but NOT recorded — it is never
//   silently unrecorded.
//
// PERMISSION ENFORCEMENT — drivers.approve:
// RLS enforces drivers.approve NOWHERE, so reviewDriver() and
// reviewDocument() check has_permission('drivers.approve') via rpc
// BEFORE touching the row and refuse in plain language when the caller
// lacks it. That client-side check stops an honest admin using the
// Control Center; migration
// supabase/migrations/0005_admin_permission_guards.sql is APPLIED LIVE
// (2026-12-01) and adds trigger guards that check
// has_permission('drivers.approve') server-side, so the permission is
// now enforced in the database too.
//
// UI-only permissions: support.manage, notifications.manage,
// tracking.manage, reports.view and payouts.approve are NOT
// referenced by any RLS policy. They are enforced in the admin UI /
// data layer only, for now — an admin without them simply does not
// see the controls for those later-stage sections.
//
// The two KYC permissions are NOT in that list: migration 0017
// enforces them server-side. kyc.approve is referenced by the
// driver_kyc reviewer UPDATE policy and inside the SECURITY DEFINER
// functions kyc_ssn() / masked_kyc() / kyc_queue(); kyc.view is
// checked inside masked_kyc() and kyc_queue(). Until 0017 is
// applied, has_permission() returns false for both and the RPCs
// refuse — the safe direction.

import { supabase } from './supabase'
import type { Json } from './database.types'
import type {
  AdminPermissionRow,
  AdminRoleRow,
  AuditLogRow,
  DeliveryAssignmentRow,
  DeliveryRow,
  DeliveryStatus,
  DocumentStatus,
  DocumentType,
  DriverAvailabilityRow,
  DriverDocumentRow,
  DriverOfferRow,
  DriverProfileRow,
  DriverStatus,
  DriverVehicleRow,
  NotificationRow,
  OfferResponseRow,
  PayoutRow,
  ProfileRow,
} from './database.types'
import {
  loadEarnings,
  loadPayouts,
  loadSupportTickets,
  type TicketWithMessages,
} from './driverData'
import {
  ALLOWED_PROFILE_PICTURE_TYPES,
  DRIVER_PROFILE_PICTURES_BUCKET,
  MAX_PROFILE_PICTURE_SIZE,
  sanitiseFileName,
} from './driverProfile'
import {
  isKycAvailable,
  loadKycForDriver,
  loadKycQueue,
  loadKycStatus,
  type KycQueueRow,
  type KycReview,
} from './kycData'
import { allKycDocumentsSigned } from './kycDocuments'
import {
  sendDecisionEmail,
  type EmailSendResult,
} from './emailNotifications'

// ------------------------------------------------- roles & permissions -----

/** The six admin roles (brief section 6). */
export const ADMIN_ROLES = [
  'super_admin',
  'operations_manager',
  'dispatch_manager',
  'driver_support',
  'finance_manager',
  'compliance_manager',
] as const

export type AdminRoleName = (typeof ADMIN_ROLES)[number]

export const ROLE_DISPLAY_NAMES: Record<AdminRoleName, string> = {
  super_admin: 'Super Admin',
  operations_manager: 'Operations Manager',
  dispatch_manager: 'Dispatch Manager',
  driver_support: 'Driver Support',
  finance_manager: 'Finance Manager',
  compliance_manager: 'Compliance Manager',
}

/**
 * The default permission matrix. These are the permissions each role
 * gets from seedDefaultRolePermissions(). The first five permissions
 * per role are the ones RLS enforces on writes; support.manage,
 * notifications.manage, tracking.manage, reports.view and
 * payouts.approve are UI / data-layer only (see the header note) —
 * no RLS policy references them. payouts.approve is Super Admin
 * only: RLS still requires payouts.process for the payout update,
 * so an approver needs both.
 *
 * The two KYC permissions are NOT UI-only: migration 0017 enforces
 * kyc.approve in the driver_kyc reviewer UPDATE policy and both
 * permissions inside its SECURITY DEFINER functions.
 *
 * KYC permissions: kyc.view is read-only review — an admin with it
 * can open the KYC queue and a driver's identity verification
 * (ID photo, video, last-4 SSN, masked bank) but cannot decide
 * anything and never sees a full SSN. kyc.approve is Super Admin
 * only: it decides (approve / reject / request more info) and is
 * the only permission that ever sees a full SSN, via the review RPC
 * in src/lib/kycData.ts. The split is deliberate — identity
 * documents and SSNs are the most sensitive data on the platform,
 * so the decision and the full-SSN view stay with the Super Admin
 * while Operations, Driver Support and Compliance can still review
 * masked records and chase missing items. The driver-approval gate
 * (reviewDriver() + migration 0018) does not need either permission
 * itself — it only reads the KYC status.
 */
export const ROLE_PERMISSION_MATRIX: Record<AdminRoleName, string[]> = {
  super_admin: [
    'drivers.approve',
    'deliveries.manage',
    'dispatch.assign',
    'earnings.manage',
    'earnings.adjust',
    'payouts.process',
    'payouts.approve',
    'offers.manage',
    'roles.manage',
    'support.manage',
    'notifications.manage',
    'tracking.manage',
    'reports.view',
    'kyc.approve',
    'kyc.view',
  ],
  operations_manager: [
    'drivers.approve',
    'deliveries.manage',
    'dispatch.assign',
    'tracking.manage',
    'support.manage',
    'reports.view',
    'kyc.view',
  ],
  dispatch_manager: ['dispatch.assign', 'tracking.manage', 'reports.view'],
  driver_support: ['support.manage', 'reports.view', 'kyc.view'],
  finance_manager: [
    'earnings.manage',
    'earnings.adjust',
    'payouts.process',
    'reports.view',
  ],
  compliance_manager: ['drivers.approve', 'reports.view', 'kyc.view'],
}

/** What each permission controls, in plain language (Roles page). */
export const PERMISSION_DESCRIPTIONS: Record<string, string> = {
  'drivers.approve':
    'Approve, reject, suspend, reactivate and deactivate drivers, review their documents, edit a driver’s contact and licence details, and create or delete driver records. Enforced by RLS on driver_profiles writes (migrations 0005, 0015, 0016).',
  'deliveries.manage':
    'Create and change deliveries. Enforced by RLS.',
  'dispatch.assign':
    'Assign deliveries to drivers by hand (Stage 7). Enforced by RLS.',
  'earnings.manage': 'Create driver earnings rows (Stage 9). Enforced by RLS.',
  'earnings.adjust':
    'Add earnings adjustments (Stage 9). Enforced by RLS.',
  'payouts.process':
    'Approve delivered deliveries to create their payouts, and record refunds and reversals. Enforced by RLS.',
  'payouts.approve':
    'Approve payouts (under review → processing) and mark them paid out. Super Admin only. An approver also needs payouts.process, because RLS still requires it for the payout update — a Finance Manager has payouts.process but not payouts.approve, so they can prepare payouts and handle refunds and reversals, but cannot approve or mark paid out.',
  'offers.manage': 'Create and manage driver offers (Stage 10). Enforced by RLS.',
  'roles.manage':
    'Grant and revoke admin roles and change role permissions. Enforced by RLS.',
  'support.manage':
    'Answer driver support tickets (Stage 11). UI / data-layer only — no RLS policy uses it yet.',
  'notifications.manage':
    'Send notifications to drivers (Stage 10). UI / data-layer only — no RLS policy uses it yet: the notifications insert policy only checks is_admin().',
  'tracking.manage':
    'Live tracking and delivery corrections (Stage 8). UI / data-layer only — no RLS policy uses it yet.',
  'reports.view':
    'View reports (Stage 11). UI / data-layer only — no RLS policy uses it yet.',
  'kyc.approve':
    'Review identity verification (SSN, ID photo, video) and approve, reject or ask for more information. Super Admin only — the only permission that ever sees a full SSN (via the kyc_ssn() RPC in migration 0017). Enforced server-side: the driver_kyc reviewer UPDATE policy and the kyc_ssn() / masked_kyc() / kyc_queue() functions check it. The driver-approval gate is enforced separately (reviewDriver() + migration 0018).',
  'kyc.view':
    'Review identity verification with masked details only: ID photo, video, last-4 SSN and masked bank details. Read-only — cannot approve, reject or ask for more information, and never sees a full SSN. Enforced server-side inside the migration 0017 SECURITY DEFINER functions masked_kyc() and kyc_queue().',
}

/** Permissions no RLS policy references (UI / data-layer only). */
export const UI_ONLY_PERMISSIONS = [
  'support.manage',
  'notifications.manage',
  'tracking.manage',
  'reports.view',
  'payouts.approve',
]

// ------------------------------------------------------------ small utils ---

export function displayName(
  account: ProfileRow | null | undefined,
  fallback: string,
): string {
  if (!account) return fallback
  const name = `${account.first_name ?? ''} ${account.last_name ?? ''}`.trim()
  return name || account.email || fallback
}

/** Short readable text for an audit previous/new value, e.g.
 *  "status: pending" or "status: pending, rejection_reason: …". */
export function auditValueText(value: Json | null | undefined): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'string') return value
  if (typeof value !== 'object') return String(value)
  const parts = Object.entries(value).map(([key, val]) => {
    const text =
      typeof val === 'object' ? JSON.stringify(val) : String(val ?? '')
    return `${key}: ${text}`
  })
  const joined = parts.join(', ')
  return joined.length > 120 ? `${joined.slice(0, 117)}…` : joined
}

export function driverStatusLabel(status: DriverStatus): string {
  switch (status) {
    case 'pending':
      return 'Pending'
    case 'under_review':
      return 'Under review'
    case 'waitlisted':
      return 'Waitlist'
    case 'approved':
      return 'Approved'
    case 'rejected':
      return 'Rejected'
    case 'suspended':
      return 'Suspended'
    case 'deactivated':
      return 'Deactivated'
  }
}

export function deliveryStatusLabel(status: DeliveryStatus): string {
  return status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

export function documentTypeLabel(type: DocumentType): string {
  switch (type) {
    case 'drivers_licence':
      return 'Driving licence'
    case 'drivers_licence_back':
      return 'Back of driving licence'
    case 'vehicle_registration':
      return 'Vehicle registration'
    case 'vehicle_insurance':
      return 'Vehicle insurance'
    case 'proof_of_address':
      return 'Proof of address'
    case 'background_check':
      return 'Background check'
    case 'id_photo':
      return 'ID photo'
    case 'other':
      return 'Other document'
  }
}

export function documentStatusLabel(status: DocumentStatus): string {
  switch (status) {
    case 'pending':
      return 'Pending'
    case 'under_review':
      return 'Under review'
    case 'approved':
      return 'Approved'
    case 'rejected':
      return 'Rejected'
    case 'expired':
      return 'Expired'
  }
}

/**
 * Plain-language label for a KYC status. Takes a plain string (not
 * the KycStatus union) so it keeps working if Builder A adds a
 * status value later — unknown values are shown as-is, words
 * separated, instead of crashing or showing nothing.
 */
export function kycStatusLabel(status: string | null | undefined): string {
  if (!status) return 'Not submitted'
  switch (status) {
    case 'not_started':
    case 'not_submitted':
      return 'Not submitted'
    case 'pending':
      return 'Pending review'
    case 'under_review':
      return 'Under review'
    case 'approved':
      return 'Approved'
    case 'rejected':
      return 'Rejected'
    case 'needs_info':
      return 'Needs more information'
    default:
      return status
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase())
  }
}

/** Badge tone for a KYC status (StatusBadge tones). */
export function kycStatusTone(
  status: string | null | undefined,
): 'approved' | 'rejected' | 'pending' | 'under_review' | 'neutral' {
  switch (status) {
    case 'approved':
      return 'approved'
    case 'rejected':
      return 'rejected'
    case 'pending':
      return 'pending'
    case 'under_review':
      return 'under_review'
    default:
      return 'neutral'
  }
}

// ------------------------------------------------------- session helpers ----

/** The signed-in admin's Auth user id, or an error when signed out. */
export async function currentAdminId(): Promise<string> {
  const { data, error } = await supabase.auth.getUser()
  if (error) throw error
  if (!data.user) throw new Error('You need to sign in again.')
  return data.user.id
}

/**
 * Check a named permission via the has_permission() rpc (0002). Throws
 * a plain-language error when the caller lacks it — the caller must
 * refuse the action, not just hide the button.
 */
export async function requirePermission(perm: string): Promise<void> {
  const { data, error } = await supabase.rpc('has_permission', { perm })
  if (error) throw error
  if (!data) {
    throw new Error(
      `You do not have the ${perm} permission. Ask a Super Admin to grant it to your role.`,
    )
  }
}

/**
 * Write one audit row via audit_action() (0004). It inserts with
 * actor_id = auth.uid() server-side and returns the row id.
 *
 * Previous values are normalised, never invented: a missing previous
 * value is stored as null (never '?'), and a status-change row whose
 * previous status is unknown is stored with a null status, not a
 * '?' placeholder. Callers that know the previous status must pass
 * it — every status_change call site in the codebase does (see
 * changeDeliveryStatus, changeTicketStatus, setOfferStatus,
 * approvePayout / markPayoutPaidOut / markPayoutFailed).
 */
export async function writeAudit(
  action: string,
  targetType: string,
  targetId: string | null,
  previousValue: Json | null,
  newValue: Json | null,
  reason: string | null,
): Promise<void> {
  const normalise = (value: Json | null): Json | null => {
    if (value === null || value === undefined) return null
    if (typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, Json>
      if (
        action.endsWith('.status_change') &&
        'status' in record &&
        (record.status === null ||
          record.status === undefined ||
          record.status === '?' ||
          record.status === 'unknown' ||
          record.status === '')
      ) {
        return { ...record, status: null }
      }
    }
    return value
  }
  const { error } = await supabase.rpc('audit_action', {
    p_action: action,
    p_target_type: targetType,
    p_target_id: targetId ?? null,
    p_previous_value: normalise(previousValue),
    p_new_value: normalise(newValue),
    p_reason: reason ?? null,
  })
  if (error) throw error
}

/**
 * The error thrown when the data change saved but its audit row did
 * not — the action must never be presented as recorded when it is not.
 */
export function auditFailedError(): Error {
  return new Error(
    'The change was saved, but the audit record could not be written. ' +
      'Tell the operations team — this action is not recorded in the audit log.',
  )
}

/** Resolve account rows for a list of Auth user ids. */
export async function loadProfilesById(
  userIds: string[],
): Promise<Map<string, ProfileRow>> {
  const unique = [...new Set(userIds.filter(Boolean))]
  if (unique.length === 0) return new Map()
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .in('id', unique)
  if (error) throw error
  return new Map((data ?? []).map((p) => [p.id, p]))
}

// ------------------------------------------------- roles & permissions -----

/** The signed-in user's active admin roles and their permissions. */
export async function loadAdminRolesAndPermissions(
  userId: string,
): Promise<{ roles: string[]; permissions: string[] }> {
  const { data: roles, error } = await supabase
    .from('admin_roles')
    .select('role_name')
    .eq('user_id', userId)
    .eq('is_active', true)
  if (error) throw error
  const roleNames = (roles ?? []).map((r) => r.role_name)
  if (roleNames.length === 0) return { roles: [], permissions: [] }

  const { data: perms, error: permError } = await supabase
    .from('admin_permissions')
    .select('permission')
    .in('role_name', roleNames)
  if (permError) throw permError
  return {
    roles: roleNames,
    permissions: [...new Set((perms ?? []).map((p) => p.permission))],
  }
}

/** All six roles with their current permissions from admin_permissions. */
export interface RoleWithPermissions {
  roleName: string
  permissions: string[]
}

export async function loadRolesAndPermissions(): Promise<
  RoleWithPermissions[]
> {
  const { data, error } = await supabase
    .from('admin_permissions')
    .select('role_name,permission')
    .order('role_name')
  if (error) throw error
  return ADMIN_ROLES.map((roleName) => ({
    roleName,
    permissions: (data ?? [])
      .filter((p) => p.role_name === roleName)
      .map((p) => p.permission),
  }))
}

export interface AdminWithAccount {
  role: AdminRoleRow
  account: ProfileRow | null
  grantedByName: string | null
}

/** Active admin role rows, with the person's name/email resolved. */
export async function loadActiveAdmins(): Promise<AdminWithAccount[]> {
  const { data, error } = await supabase
    .from('admin_roles')
    .select('*')
    .eq('is_active', true)
    .order('granted_at', { ascending: false })
  if (error) throw error
  const rows = data ?? []
  if (rows.length === 0) return []
  const accounts = await loadProfilesById([
    ...rows.map((r) => r.user_id),
    ...rows.map((r) => r.granted_by).filter((id): id is string => Boolean(id)),
  ])
  return rows.map((role) => ({
    role,
    account: accounts.get(role.user_id) ?? null,
    grantedByName: role.granted_by
      ? displayName(accounts.get(role.granted_by), 'Unknown')
      : null,
  }))
}

/** Find a profile row by email (for the grant-role form). Admins can
 *  read all profiles, so this works for any registered user. */
export async function findProfileByEmail(
  email: string,
): Promise<ProfileRow | null> {
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .ilike('email', email.trim())
    .maybeSingle()
  if (error) throw error
  return data
}

/**
 * Grant a role to a user. Requires roles.manage. Only a Super Admin
 * may grant the super_admin role itself. Refuses a duplicate active
 * role; a previously revoked row is re-activated instead of inserting
 * a second row (admin_roles has a unique (user_id, role_name)
 * constraint, so a plain insert would fail).
 */
export async function grantRole(
  userId: string,
  roleName: string,
  grantedBy: string,
): Promise<AdminRoleRow> {
  await requirePermission('roles.manage')
  if (roleName === 'super_admin') {
    const caller = await loadAdminRolesAndPermissions(grantedBy)
    if (!caller.roles.includes('super_admin')) {
      throw new Error(
        'Only a Super Admin can grant the Super Admin role.',
      )
    }
  }

  const { data: existing, error: existingError } = await supabase
    .from('admin_roles')
    .select('*')
    .eq('user_id', userId)
    .eq('role_name', roleName)
    .maybeSingle()
  if (existingError) throw existingError

  let row: AdminRoleRow
  if (existing) {
    if (existing.is_active) {
      throw new Error('This person already has that role.')
    }
    const { data, error } = await supabase
      .from('admin_roles')
      .update({
        is_active: true,
        granted_by: grantedBy,
        granted_at: new Date().toISOString(),
      })
      .eq('id', existing.id)
      .select()
      .single()
    if (error) throw error
    row = data
  } else {
    const { data, error } = await supabase
      .from('admin_roles')
      .insert({
        user_id: userId,
        role_name: roleName,
        is_active: true,
        granted_by: grantedBy,
      })
      .select()
      .single()
    if (error) throw error
    row = data
  }

  try {
    await writeAudit('role.grant', 'admin_roles', row.id, null, {
      user_id: userId,
      role_name: roleName,
    }, null)
  } catch {
    throw auditFailedError()
  }
  return row
}

/**
 * Revoke a role: sets is_active = false, never deletes the row, so
 * the history stays. Requires roles.manage. Only a Super Admin may
 * revoke the super_admin role itself.
 */
export async function revokeRole(roleRowId: string): Promise<void> {
  await requirePermission('roles.manage')
  const adminId = await currentAdminId()
  const { data: row, error } = await supabase
    .from('admin_roles')
    .select('*')
    .eq('id', roleRowId)
    .single()
  if (error) throw error
  if (row.role_name === 'super_admin') {
    const caller = await loadAdminRolesAndPermissions(adminId)
    if (!caller.roles.includes('super_admin')) {
      throw new Error(
        'Only a Super Admin can revoke the Super Admin role.',
      )
    }
  }
  const { error: updateError } = await supabase
    .from('admin_roles')
    .update({ is_active: false })
    .eq('id', roleRowId)
  if (updateError) throw updateError
  try {
    await writeAudit(
      'role.revoke',
      'admin_roles',
      row.id,
      { user_id: row.user_id, role_name: row.role_name, is_active: true },
      { user_id: row.user_id, role_name: row.role_name, is_active: false },
      null,
    )
  } catch {
    throw auditFailedError()
  }
}

export interface CreateStaffAccountInput {
  email: string
  /** One of the six admin roles in ADMIN_ROLES. */
  role: string
}

/**
 * Create a staff (admin) user for someone who already has an
 * account. Requires roles.manage, checked FIRST. This is the staff
 * half of the F3 two-step flow — the same limitation that used to
 * apply to drivers before migration 0025 (admin-created drivers
 * now get their Auth user from the create_admin_driver RPC):
 *
 * TWO-STEP FLOW — read this before wiring the UI:
 * 1. The person must already have an account: they sign up through
 *    the normal Register page (which creates the Supabase Auth user
 *    and the profiles row), or an operator creates the Auth user in
 *    the Supabase dashboard (Authentication → Users). A profiles row
 *    cannot be invented by an admin — profiles.id references
 *    auth.users(id) — and the Auth Admin API cannot be called from
 *    client code, so this function can never create the Auth user or
 *    the profiles row itself.
 * 2. This function then grants the role via the existing grantRole()
 *    path (which writes its own role.grant audit row and enforces
 *    the Super Admin restriction on the super_admin role), and
 *    writes one staff.create audit row. Either way exactly one
 *    staff.* audit row is written (staff.invite when no account
 *    exists, staff.create when the role is granted).
 *
 * When no account exists for the email yet, no role is granted: one
 * audit row (staff.invite) records the invitation and the function
 * throws a plain-language error telling the admin the person must
 * sign up first. Removing a login remains a Supabase dashboard
 * operation — client code cannot delete an Auth user either.
 */
export async function createStaffAccount(
  input: CreateStaffAccountInput,
): Promise<AdminRoleRow> {
  await requirePermission('roles.manage')
  const email = input.email.trim()
  const roleName = input.role.trim()
  if (email.indexOf('@') < 1) {
    throw new Error('Enter a valid email address.')
  }
  if (!ADMIN_ROLES.includes(roleName as AdminRoleName)) {
    throw new Error('Choose a valid role.')
  }

  const account = await findProfileByEmail(email)
  if (!account) {
    try {
      await writeAudit(
        'staff.invite',
        'profiles',
        null,
        null,
        { email, role_name: roleName },
        'Staff invited — no account exists for this email yet.',
      )
    } catch {
      throw auditFailedError()
    }
    throw new Error(
      `No account exists for ${email} yet. Ask the person to sign up first (Register page), then create their staff user from here — the sign-up links by email automatically. The invitation has been recorded.`,
    )
  }

  const adminId = await currentAdminId()
  const row = await grantRole(account.id, roleName, adminId)
  try {
    await writeAudit(
      'staff.create',
      'admin_roles',
      row.id,
      null,
      { user_id: account.id, email: account.email, role_name: roleName },
      null,
    )
  } catch {
    throw auditFailedError()
  }
  return row
}

/**
 * Add or remove one permission on a role. Requires roles.manage.
 * Adding a permission that already exists (or removing one that does
 * not) is a no-op and writes no audit row.
 */
export async function setRolePermission(
  roleName: string,
  permission: string,
  grant: boolean,
): Promise<void> {
  await requirePermission('roles.manage')
  const { data: existing, error } = await supabase
    .from('admin_permissions')
    .select('*')
    .eq('role_name', roleName)
    .eq('permission', permission)
    .maybeSingle()
  if (error) throw error

  if (grant) {
    if (existing) return
    const { data, error: insertError } = await supabase
      .from('admin_permissions')
      .insert({ role_name: roleName, permission })
      .select()
      .single()
    if (insertError) throw insertError
    try {
      await writeAudit(
        'role.permission.add',
        'admin_permissions',
        data.id,
        null,
        { role_name: roleName, permission },
        null,
      )
    } catch {
      throw auditFailedError()
    }
    return
  }

  if (!existing) return
  const { error: deleteError } = await supabase
    .from('admin_permissions')
    .delete()
    .eq('id', existing.id)
  if (deleteError) throw deleteError
  try {
    await writeAudit(
      'role.permission.remove',
      'admin_permissions',
      existing.id,
      { role_name: roleName, permission },
      null,
      null,
    )
  } catch {
    throw auditFailedError()
  }
}

/**
 * Insert the default permission matrix (ROLE_PERMISSION_MATRIX) for
 * any role that has none seeded yet, skipping rows that already exist
 * — idempotent, so it is safe to run after the first-admin SQL in
 * docs/BACKEND.md already seeded super_admin. Requires roles.manage.
 * One audit row per call (action roles.seed_defaults), not one per
 * permission, to keep the audit log readable. Returns how many rows
 * were inserted; when nothing was missing, nothing is written and no
 * audit row is added.
 *
 * Stage 12 check (item 22): the matrix already covers ALL six
 * roles, and the Roles page already has a "Set up default
 * permissions" button wired to this function. The live Roles page
 * showed operations_manager, dispatch_manager and compliance_manager
 * with "No permissions set up yet" only because the seed was never
 * run for them (the first-admin SQL seeded super_admin, finance
 * and driver_support only). Run it from the Roles page — no code
 * change was needed here.
 *
 * KYC (2026-12-02): the seed covers the two new permissions
 * (kyc.approve, kyc.view) by construction — it inserts every
 * ROLE_PERMISSION_MATRIX row that is missing, so the next run seeds
 * kyc.view for Operations Manager, Driver Support and Compliance
 * Manager and both permissions for Super Admin. Nothing extra was
 * needed here beyond the matrix entries.
 */
export async function seedDefaultRolePermissions(): Promise<{
  seeded: number
}> {
  await requirePermission('roles.manage')
  const { data: existing, error } = await supabase
    .from('admin_permissions')
    .select('role_name,permission')
  if (error) throw error
  const have = new Set(
    (existing ?? []).map((p) => `${p.role_name}:${p.permission}`),
  )
  const missing: Array<{ role_name: string; permission: string }> = []
  for (const roleName of ADMIN_ROLES) {
    for (const permission of ROLE_PERMISSION_MATRIX[roleName]) {
      if (!have.has(`${roleName}:${permission}`)) {
        missing.push({ role_name: roleName, permission })
      }
    }
  }
  if (missing.length === 0) return { seeded: 0 }
  const { error: insertError } = await supabase
    .from('admin_permissions')
    .insert(missing)
  if (insertError) throw insertError
  try {
    await writeAudit(
      'roles.seed_defaults',
      'admin_permissions',
      null,
      null,
      ROLE_PERMISSION_MATRIX as unknown as Json,
      null,
    )
  } catch {
    throw auditFailedError()
  }
  return { seeded: missing.length }
}

// ---------------------------------------------------------- dashboard ------

export interface AuditLogWithActor {
  log: AuditLogRow
  actorName: string
  actorEmail: string | null
}

/** Resolve actor names/emails for a list of audit rows. */
export async function withActors(
  logs: AuditLogRow[],
): Promise<AuditLogWithActor[]> {
  const accounts = await loadProfilesById(
    logs.map((l) => l.actor_id).filter((id): id is string => Boolean(id)),
  )
  return logs.map((log) => {
    const account = log.actor_id ? accounts.get(log.actor_id) : undefined
    return {
      log,
      actorName: account ? displayName(account, 'Unknown') : 'Unknown',
      actorEmail: account?.email ?? null,
    }
  })
}

export interface AdminDashboardData {
  driversByStatus: Record<DriverStatus, number>
  totalDrivers: number
  needsReviewCount: number
  deliveriesByStatus: Record<string, number>
  totalDeliveries: number
  totalEarnings: number
  totalPayouts: number
  /** Payouts currently under review (amount total). */
  underReviewPayouts: number
  /** Offers currently active (visible to eligible drivers). */
  activeOffersCount: number
  /** In-app notifications sent (one row per recipient). */
  notificationsSentCount: number
  /** Support tickets open or in progress (Stage 11). */
  openTicketsCount: number
  /** Drivers whose identity verification is waiting for review.
   *  0 when identity verification is not set up yet — see
   *  kycAvailable. */
  kycPendingCount: number
  /** False when migration 0017 has not been applied yet (the KYC
   *  table does not exist), so the dashboard shows "not set up yet"
   *  instead of a count. */
  kycAvailable: boolean
  recentAudit: AuditLogWithActor[]
  recentDrivers: DriverListItem[]
  recentDeliveries: DeliveryRow[]
}

/** Live counts and recent activity for the admin dashboard. Sums are
 *  computed in code from the rows — no values are invented. */
export async function loadAdminDashboard(): Promise<AdminDashboardData> {
  const [
    { data: drivers, error: driversError },
    { data: deliveries, error: deliveriesError },
    { data: earnings, error: earningsError },
    { data: payouts, error: payoutsError },
    { data: audit, error: auditError },
    { data: recentDrivers, error: recentDriversError },
    { data: recentDeliveries, error: recentDeliveriesError },
    { count: activeOffersCount, error: activeOffersError },
    { count: notificationsSentCount, error: notificationsError },
    { count: openTicketsCount, error: openTicketsError },
  ] = await Promise.all([
    supabase.from('driver_profiles').select('status'),
    supabase.from('deliveries').select('status'),
    supabase.from('driver_earnings').select('amount'),
    supabase.from('payouts').select('amount,status'),
    supabase
      .from('audit_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(10),
    supabase
      .from('driver_profiles')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(5),
    supabase
      .from('deliveries')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(5),
    supabase
      .from('driver_offers')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'active'),
    supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('channel', 'in_app')
      .is('deleted_at', null),
    supabase
      .from('support_tickets')
      .select('id', { count: 'exact', head: true })
      .is('deleted_at', null)
      .in('status', ['open', 'in_progress']),
  ])
  if (driversError) throw driversError
  if (deliveriesError) throw deliveriesError
  if (earningsError) throw earningsError
  if (payoutsError) throw payoutsError
  if (auditError) throw auditError
  if (recentDriversError) throw recentDriversError
  if (recentDeliveriesError) throw recentDeliveriesError
  if (activeOffersError) throw activeOffersError
  if (notificationsError) throw notificationsError
  if (openTicketsError) throw openTicketsError

  const driversByStatus: Record<DriverStatus, number> = {
    pending: 0,
    under_review: 0,
    waitlisted: 0,
    approved: 0,
    rejected: 0,
    suspended: 0,
    deactivated: 0,
  }
  for (const d of drivers ?? []) {
    driversByStatus[d.status as DriverStatus] =
      (driversByStatus[d.status as DriverStatus] ?? 0) + 1
  }
  const deliveriesByStatus: Record<string, number> = {}
  for (const d of deliveries ?? []) {
    deliveriesByStatus[d.status] = (deliveriesByStatus[d.status] ?? 0) + 1
  }

  const recentDriverItems = await joinDriverAccounts(recentDrivers ?? [])
  // KYC pending count, read from the review queue (loadKycQueueSafe
  // degrades to available: false while migration 0017 is unapplied,
  // so the dashboard never fails on KYC — it just shows "not set up
  // yet"). Kept out of the Promise.all above because its failure
  // mode is different from the other counts (a missing table is
  // expected before 0017, not an error).
  let kycPendingCount = 0
  let kycAvailable = true
  try {
    const kycQueue = await loadKycQueueSafe()
    kycAvailable = kycQueue.available
    // The queue also returns decided rows (rejected, approved) —
    // only the ones still needing a reviewer or the driver count.
    kycPendingCount = kycQueue.rows.filter(
      (row) =>
        kycNeedsReview(row.status) &&
        // 'pending' with Step 4 unfinished is a driver still
        // completing KYC, not one awaiting review (2026-12-12).
        row.documents_complete !== false,
    ).length
  } catch (err) {
    if (isMissingTableError(err)) {
      kycAvailable = false
    } else {
      throw err
    }
  }
  return {
    driversByStatus,
    totalDrivers: (drivers ?? []).length,
    needsReviewCount:
      driversByStatus.pending + driversByStatus.under_review,
    deliveriesByStatus,
    totalDeliveries: (deliveries ?? []).length,
    totalEarnings: (earnings ?? []).reduce((s, r) => s + r.amount, 0),
    totalPayouts: (payouts ?? []).reduce((s, r) => s + r.amount, 0),
    underReviewPayouts: (payouts ?? [])
      .filter((p) => p.status === 'under_review')
      .reduce((s, r) => s + r.amount, 0),
    activeOffersCount: activeOffersCount ?? 0,
    notificationsSentCount: notificationsSentCount ?? 0,
    openTicketsCount: openTicketsCount ?? 0,
    kycPendingCount,
    kycAvailable,
    recentAudit: await withActors(audit ?? []),
    recentDrivers: recentDriverItems,
    recentDeliveries: recentDeliveries ?? [],
  }
}

// ------------------------------------------------------------- drivers -----

export interface DriverListItem {
  driver: DriverProfileRow
  account: ProfileRow | null
  /**
   * True when every Step 4 KYC document is signed (final
   * SUBMIT done), false when known incomplete — including no
   * driver_kyc row at all (identity verification never
   * submitted). Only populated by listDrivers() for
   * pending/under_review rows; null/undefined when unknown
   * (other statuses, migration missing, or the caller lacks
   * kyc.view/kyc.approve) — callers then show the plain
   * status badge (2026-12-12).
   */
  kycDocumentsComplete?: boolean | null
}

/** Join account rows onto driver_profiles rows (separate queries
 *  joined in code — the typed client declares no embedded relations). */
async function joinDriverAccounts(
  drivers: DriverProfileRow[],
): Promise<DriverListItem[]> {
  if (drivers.length === 0) return []
  const accounts = await loadProfilesById(drivers.map((d) => d.user_id))
  return drivers.map((driver) => ({
    driver,
    account: accounts.get(driver.user_id) ?? null,
  }))
}

export interface DriverListFilter {
  /** 'all' or one DriverStatus; default 'all'. */
  status?: string
  /** Free text matched against name and email. */
  search?: string
  /** Include soft-deleted drivers (deleted_at set, migration 0016).
   *  Default false — deleted drivers are hidden from the list. */
  includeDeleted?: boolean
}

/**
 * All drivers, newest first (first 200 — the portal is small; a
 * server-side search is a later refinement, see docs/BACKEND.md).
 * Search and status filtering are applied client-side on the loaded
 * page. Soft-deleted drivers are excluded by default; pass
 * includeDeleted to see them (their deleted_at is on the row).
 * Before migration 0016 is applied the deleted_at column does not
 * exist yet — in that case the unfiltered list is correct, because
 * no driver can be deleted.
 */
export async function listDrivers(
  filter: DriverListFilter = {},
): Promise<DriverListItem[]> {
  let query = supabase
    .from('driver_profiles')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200)
  if (!filter.includeDeleted) {
    query = query.is('deleted_at', null)
  }
  let { data, error } = await query
  if (error && !filter.includeDeleted) {
    const message = String(
      (error as { message?: unknown }).message ?? '',
    )
    if (message.includes('deleted_at')) {
      // Pre-0016 database: no deleted_at column yet, so nothing is
      // deleted and the unfiltered list is the right answer.
      const retry = await supabase
        .from('driver_profiles')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(200)
      data = retry.data
      error = retry.error
    }
  }
  if (error) throw error
  let items = await joinDriverAccounts(data ?? [])

  const search = filter.search?.trim().toLowerCase()
  if (search) {
    items = items.filter((item) => {
      const name = displayName(item.account, '').toLowerCase()
      const email = (item.account?.email ?? '').toLowerCase()
      return name.includes(search) || email.includes(search)
    })
  }
  if (filter.status && filter.status !== 'all') {
    items = items.filter((item) => item.driver.status === filter.status)
  }
  // A pending/under_review profile is not necessarily awaiting
  // review: KYC may be unfinished (Step 4 unsigned, or identity
  // verification never submitted — no driver_kyc row). Read
  // those rows' masked KYC records so the list can badge them
  // "Incomplete — KYC not finished" instead of "Needs review"
  // (Robin Leland, 2026-12-12). Admin-created (kyc_exempt)
  // drivers skip KYC. A failed read (no kyc.view permission,
  // migration missing) leaves the field null and the plain
  // badge stands — never fail the whole list for this.
  const kycCandidates = items.filter(
    (item) =>
      (item.driver.status === 'pending' ||
        item.driver.status === 'under_review') &&
      !item.driver.kyc_exempt,
  )
  if (kycCandidates.length > 0) {
    const available = await isKycAvailable(kycCandidates[0].driver.id).catch(
      () => false,
    )
    if (available) {
      await Promise.all(
        kycCandidates.map(async (item) => {
          try {
            const record = await loadKycStatus(item.driver.id)
            item.kycDocumentsComplete = record
              ? allKycDocumentsSigned(record.document_signatures)
              : false
          } catch {
            item.kycDocumentsComplete = null
          }
        }),
      )
    }
  }
  return items
}

// ----------------------------------------------------- driver workspace ----

export interface AssignmentSummary {
  assignment: DeliveryAssignmentRow
  delivery: DeliveryRow | null
}

export interface WorkspaceOffer {
  offer: DriverOfferRow
  response: OfferResponseRow | null
  eligibilityReason: string | null
}

export interface DriverWorkspace {
  driver: DriverProfileRow
  account: ProfileRow | null
  approvedByName: string | null
  documents: DriverDocumentRow[]
  vehicles: DriverVehicleRow[]
  availability: DriverAvailabilityRow | null
  assignments: AssignmentSummary[]
  earningsTotal: number
  adjustmentsTotal: number
  payouts: PayoutRow[]
  offers: WorkspaceOffer[]
  notifications: NotificationRow[]
  tickets: TicketWithMessages[]
  audit: AuditLogWithActor[]
}

/**
 * Everything the driver workspace needs, from live queries. Tables are
 * queried separately and joined in code. No impersonation: this is a
 * read of the driver's records by an admin, never a "sign in as
 * driver" action — there is no such mechanism anywhere.
 */
export async function loadDriverWorkspace(
  driverProfileId: string,
): Promise<DriverWorkspace> {
  const { data: driver, error } = await supabase
    .from('driver_profiles')
    .select('*')
    .eq('id', driverProfileId)
    .single()
  if (error) throw error

  const [
    { data: account },
    { data: documents },
    { data: vehicles },
    { data: availability },
    { data: assignments },
    earnings,
    payoutData,
    { data: eligibility },
    { data: notifications },
    tickets,
  ] = await Promise.all([
    supabase
      .from('profiles')
      .select('*')
      .eq('id', driver.user_id)
      .maybeSingle(),
    supabase
      .from('driver_documents')
      .select('*')
      .eq('driver_id', driverProfileId)
      .order('created_at', { ascending: true }),
    supabase
      .from('driver_vehicles')
      .select('*')
      .eq('driver_id', driverProfileId)
      .order('is_primary', { ascending: false })
      .order('created_at', { ascending: true }),
    supabase
      .from('driver_availability')
      .select('*')
      .eq('driver_id', driverProfileId)
      .maybeSingle(),
    supabase
      .from('delivery_assignments')
      .select('*')
      .eq('driver_id', driverProfileId)
      .order('assigned_at', { ascending: false }),
    loadEarnings(driverProfileId),
    loadPayouts(driverProfileId),
    supabase
      .from('offer_eligibility')
      .select('*')
      .eq('driver_id', driverProfileId),
    supabase
      .from('notifications')
      .select('*')
      .eq('user_id', driver.user_id)
      .order('created_at', { ascending: false })
      .limit(50),
    loadSupportTickets(driverProfileId),
  ])

  const assignmentList = assignments ?? []
  const deliveryIds = [...new Set(assignmentList.map((a) => a.delivery_id))]
  const { data: deliveries } = await supabase
    .from('deliveries')
    .select('*')
    .in('id', deliveryIds.length > 0 ? deliveryIds : ['00000000-0000-0000-0000-000000000000'])
  const deliveryById = new Map((deliveries ?? []).map((d) => [d.id, d]))

  const offerIds = (eligibility ?? []).map((e) => e.offer_id)
  let offers: WorkspaceOffer[] = []
  if (offerIds.length > 0) {
    const [{ data: offerRows }, { data: responses }] = await Promise.all([
      supabase.from('driver_offers').select('*').in('id', offerIds),
      supabase
        .from('offer_responses')
        .select('*')
        .eq('driver_id', driverProfileId)
        .in('offer_id', offerIds),
    ])
    const responseByOffer = new Map(
      (responses ?? []).map((r) => [r.offer_id, r]),
    )
    const reasonByOffer = new Map(
      (eligibility ?? []).map((e) => [e.offer_id, e.reason]),
    )
    offers = (offerRows ?? []).map((offer) => ({
      offer,
      response: responseByOffer.get(offer.id) ?? null,
      eligibilityReason: reasonByOffer.get(offer.id) ?? null,
    }))
  }

  const documentIds = (documents ?? []).map((d) => d.id)
  const { data: auditRows } = await supabase
    .from('audit_logs')
    .select('*')
    .in('target_id', [driverProfileId, ...documentIds])
    .order('created_at', { ascending: false })
    .limit(50)

  const accounts = await loadProfilesById(
    [driver.approved_by].filter((id): id is string => Boolean(id)),
  )
  return {
    driver,
    account: account ?? null,
    approvedByName: driver.approved_by
      ? displayName(accounts.get(driver.approved_by), 'Unknown')
      : null,
    documents: documents ?? [],
    vehicles: vehicles ?? [],
    availability: availability ?? null,
    assignments: assignmentList.map((assignment) => ({
      assignment,
      delivery: deliveryById.get(assignment.delivery_id) ?? null,
    })),
    earningsTotal: earnings.total,
    adjustmentsTotal: earnings.adjustments.reduce(
      (s, a) => s + a.amount,
      0,
    ),
    payouts: payoutData.map((p) => p.payout),
    offers,
    notifications: notifications ?? [],
    tickets,
    audit: await withActors(auditRows ?? []),
  }
}

// ------------------------------------------- identity verification (KYC) -

/**
 * True when a Supabase error means the driver_kyc table (migration
 * 0017) does not exist yet — same check as supportData's
 * isMissingTableError for migration 0008. Every KYC read below uses
 * it so the admin side degrades gracefully while 0017 is unapplied:
 * no approval is ever blocked and no page crashes.
 */
function isMissingTableError(error: unknown): boolean {
  const err = error as { message?: unknown; code?: unknown } | null
  return (
    err?.code === 'PGRST205' ||
    /Could not find the table|relation .* does not exist/i.test(
      String(err?.message ?? ''),
    )
  )
}

/**
 * True when a KYC status still needs a reviewer or the driver:
 * 'pending' (waiting for a decision) or 'needs_info' (waiting for
 * the driver to resubmit after a request for more information).
 * The queue page and the dashboard count use this, because
 * loadKycQueue() also returns decided rows (rejected, approved)
 * for the record.
 */
export function kycNeedsReview(status: string | null | undefined): boolean {
  return status === 'pending' || status === 'needs_info'
}

export interface KycSummary {
  /** False when migration 0017 has not been applied yet. */
  available: boolean
  /** The full review, or null when the driver has not submitted KYC. */
  review: KycReview | null
}

/**
 * Full KYC review for one driver (DriverDetail KYC section and the
 * KYC detail page), with the same graceful degradation as the gate:
 * a missing driver_kyc table returns available: false instead of
 * throwing, so the page can say plainly that identity verification
 * is not set up yet. loadKycForDriver() throws when the driver has
 * no KYC row, so it is only called after loadKycStatus() has shown
 * a row exists.
 */
export async function loadKycSummary(
  driverId: string,
): Promise<KycSummary> {
  if (!(await isKycAvailable(driverId))) {
    return { available: false, review: null }
  }
  const record = await loadKycStatus(driverId)
  if (!record) {
    return { available: true, review: null }
  }
  return { available: true, review: await loadKycForDriver(driverId) }
}

/**
 * KYC queue with graceful degradation: a missing driver_kyc table
 * returns available: false and no rows instead of throwing, so the
 * queue page and the dashboard count can say plainly that identity
 * verification is not set up yet. loadKycQueue() itself returns an
 * empty list when 0017 is unapplied, so availability is probed
 * separately with isKycAvailable() — the zero UUID is not a real
 * driver, it only asks whether the masked_kyc() function exists.
 */
export async function loadKycQueueSafe(): Promise<{
  available: boolean
  rows: KycQueueRow[]
}> {
  const available = await isKycAvailable(
    '00000000-0000-0000-0000-000000000000',
  )
  if (!available) return { available: false, rows: [] }
  return { available: true, rows: await loadKycQueue() }
}

// -------------------------------------------------------- driver review ----

export type DriverReviewAction =
  | 'reject'
  | 'suspend'
  | 'reactivate'
  | 'deactivate'

/**
 * Reject / suspend / reactivate / deactivate a driver.
 *
 * Permission: has_permission('drivers.approve') is checked via rpc
 * FIRST — RLS enforces drivers.approve nowhere (see the header note),
 * so this client-side check fails fast in plain language; migration
 * 0005 (applied live 2026-12-01) adds the server-side trigger guards
 * behind it.
 *
 * Reason is required for reject, suspend and deactivate (deactivation
 * has no column for it — the reason lives only in the audit row).
 * Every action writes an audit row (driver.reject /
 * driver.suspend / driver.reactivate / driver.deactivate); if the
 * audit write fails after the update succeeded, this throws an error
 * saying the action was saved but NOT recorded.
 *
 * Approving a driver is NOT done here anymore: approving their
 * identity verification (reviewKyc() in kycData.ts) approves the
 * driver in the same step, so there is a single approval and no
 * second button to miss. Migration 0018 still guards the profile
 * update server-side — a profile may only move to 'approved' once
 * the KYC is approved.
 */
export async function reviewDriver(
  driverProfileId: string,
  action: DriverReviewAction,
  reason: string | null,
): Promise<DriverProfileRow> {
  const trimmedReason = reason?.trim() ?? ''
  if (
    (action === 'reject' || action === 'suspend' || action === 'deactivate') &&
    !trimmedReason
  ) {
    throw new Error(
      action === 'reject'
        ? 'A reason is required to reject a driver.'
        : action === 'suspend'
          ? 'A reason is required to suspend a driver.'
          : 'A reason is required to deactivate a driver.',
    )
  }

  await requirePermission('drivers.approve')

  const { data: current, error } = await supabase
    .from('driver_profiles')
    .select('*')
    .eq('id', driverProfileId)
    .single()
  if (error) throw error

  const now = new Date().toISOString()
  let update: Partial<DriverProfileRow>
  switch (action) {
    case 'reject':
      if (!['pending', 'under_review'].includes(current.status)) {
        throw new Error(
          `A ${driverStatusLabel(current.status).toLowerCase()} driver cannot be rejected from here.`,
        )
      }
      update = { status: 'rejected', rejection_reason: trimmedReason }
      break
    case 'suspend':
      if (current.status !== 'approved') {
        throw new Error(
          'Only an approved driver can be suspended.',
        )
      }
      update = {
        status: 'suspended',
        suspended_at: now,
        suspension_reason: trimmedReason,
      }
      break
    case 'reactivate':
      if (current.status !== 'suspended') {
        throw new Error('Only a suspended driver can be reactivated.')
      }
      update = {
        status: current.approved_at ? 'approved' : 'under_review',
        suspended_at: null,
        suspension_reason: null,
      }
      break
    case 'deactivate':
      if (current.status === 'deactivated') {
        throw new Error('This driver is already deactivated.')
      }
      // No deactivation_reason column exists — the reason is recorded
      // in the audit row only.
      update = { status: 'deactivated' }
      break
  }

  const { data: updated, error: updateError } = await supabase
    .from('driver_profiles')
    .update(update)
    .eq('id', driverProfileId)
    .select()
    .single()
  if (updateError) throw updateError

  try {
    await writeAudit(
      `driver.${action}`,
      'driver_profiles',
      driverProfileId,
      { status: current.status },
      { status: update.status },
      trimmedReason || null,
    )
  } catch {
    throw auditFailedError()
  }
  return updated
}

/** Plain-language notice when migration 0022 has not been applied. */
export const WAITLIST_NOT_APPLIED_NOTICE =
  'The waitlist is not set up yet — migration 0022 has not been applied to the database.'

/**
 * True when a Supabase error means migration 0022 has not been
 * applied yet: the approve_from_waitlist() function does not
 * exist. Same detection pattern as isDecideKycNotAppliedError()
 * in kycData.ts (PostgREST PGRST202: function not found in the
 * schema cache).
 */
function isWaitlistNotAppliedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const record = err as { code?: unknown; message?: unknown }
  if (record.code === 'PGRST202') return true
  const message = String(record.message ?? '')
  return (
    /could not find the function/i.test(message) &&
    /approve_from_waitlist/.test(message)
  )
}

/**
 * Approve a driver from the waitlist, giving them portal access.
 * Requires drivers.approve, checked FIRST. The whole move runs
 * server-side in one call to approve_from_waitlist() (migration
 * 0022, SECURITY DEFINER): it refuses unless the driver is
 * currently 'waitlisted', flips them to 'approved' (approved_at /
 * approved_by set) and writes one 'driver.approve' audit row.
 * Migration 0018's gate still fires on the move to 'approved' and
 * passes, because a waitlisted driver's KYC is approved by
 * construction. If migration 0022 has not been applied yet, the
 * call fails with a plain-language notice instead of a database
 * error — never a silent failure and never a fake success.
 */
export async function approveFromWaitlist(
  driverProfileId: string,
): Promise<void> {
  await requirePermission('drivers.approve')
  const { error } = await supabase.rpc('approve_from_waitlist', {
    p_driver_id: driverProfileId,
  })
  if (error) {
    if (isWaitlistNotAppliedError(error)) {
      throw new Error(WAITLIST_NOT_APPLIED_NOTICE)
    }
    throw error
  }
}

export interface WaitlistRemovalEmailInput {
  /** The driver's email, from profiles.email — never guessed. */
  email: string | null
  /** First name for the greeting, or the email when unknown. */
  name: string
}

/**
 * Email a driver that a spot opened and they can now use the
 * Driver Portal — the notification the waitlist page promises
 * ("We'll notify you as soon as a spot opens"). Best-effort and
 * never throws: call it AFTER approveFromWaitlist() succeeds, so
 * a failed email never rolls back or blocks the approval, and the
 * caller reports the outcome (emailResultNote) next to its own
 * success message. A missing or invalid email comes back as
 * 'skipped' so the caller says nothing instead of reporting a
 * failure that never happened.
 */
export async function sendWaitlistRemovalEmail(
  input: WaitlistRemovalEmailInput,
): Promise<EmailSendResult> {
  return sendDecisionEmail(
    input.email ? { email: input.email, name: input.name } : null,
    "You're in — welcome to Toggle Driver",
    [
      `Hi ${input.name},`,
      'Good news — a spot opened for you.',
      'You can now use the Driver Portal. Sign in to see your deliveries, offers and earnings.',
    ],
  )
}

/**
 * Review one driver document. Same drivers.approve permission check
 * and audit rows as reviewDriver (actions document.approve /
 * document.reject). A note is required to reject.
 */
export async function reviewDocument(
  documentId: string,
  approve: boolean,
  note: string | null,
): Promise<DriverDocumentRow> {
  const trimmedNote = note?.trim() ?? ''
  if (!approve && !trimmedNote) {
    throw new Error('A note is required to reject a document.')
  }
  await requirePermission('drivers.approve')
  const adminId = await currentAdminId()

  const { data: current, error } = await supabase
    .from('driver_documents')
    .select('*')
    .eq('id', documentId)
    .single()
  if (error) throw error

  const { data: updated, error: updateError } = await supabase
    .from('driver_documents')
    .update({
      status: approve ? 'approved' : 'rejected',
      reviewed_by: adminId,
      reviewed_at: new Date().toISOString(),
      review_note: trimmedNote || null,
    })
    .eq('id', documentId)
    .select()
    .single()
  if (updateError) throw updateError

  try {
    await writeAudit(
      approve ? 'document.approve' : 'document.reject',
      'driver_documents',
      documentId,
      { status: current.status },
      { status: updated.status },
      trimmedNote || null,
    )
  } catch {
    throw auditFailedError()
  }
  return updated
}

// ------------------------------------------------------- contact editing ---

export interface DriverContactInput {
  firstName: string
  lastName: string
  phone: string | null
  addressLine1: string | null
  addressLine2: string | null
  city: string | null
  state: string | null
  postalCode: string | null
  licenceNumber: string | null
  licenceExpiry: string | null
}

/**
 * Edit a driver's contact and licence details. Requires
 * drivers.approve, checked FIRST — the role matrix has no
 * finer-grained driver-edit permission, so drivers.approve is the
 * permission for driver record edits (Super Admin, Operations
 * Manager and Compliance Manager hold it; Driver Support does not).
 * Migration 0015 enforces the same rule server-side with trigger
 * guards on both tables, so a direct API edit by an admin without
 * the permission is refused by the database too. Approval fields
 * are NEVER touched by this form — status changes go through
 * reviewDriver() only. The change is audited (driver.contact_update).
 */
export async function updateDriverContact(
  driverProfileId: string,
  input: DriverContactInput,
): Promise<void> {
  await requirePermission('drivers.approve')

  const { data: current, error } = await supabase
    .from('driver_profiles')
    .select('*')
    .eq('id', driverProfileId)
    .single()
  if (error) throw error

  const { data: account, error: accountError } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', current.user_id)
    .single()
  if (accountError) throw accountError

  const profileUpdate = {
    first_name: input.firstName.trim(),
    last_name: input.lastName.trim(),
    phone: input.phone?.trim() || null,
  }
  const driverUpdate = {
    address_line1: input.addressLine1?.trim() || null,
    address_line2: input.addressLine2?.trim() || null,
    city: input.city?.trim() || null,
    state: input.state?.trim() || null,
    postal_code: input.postalCode?.trim() || null,
    licence_number: input.licenceNumber?.trim() || null,
    licence_expiry: input.licenceExpiry?.trim() || null,
  }
  const { error: profileError } = await supabase
    .from('profiles')
    .update(profileUpdate)
    .eq('id', current.user_id)
  if (profileError) throw profileError
  const { error: driverError } = await supabase
    .from('driver_profiles')
    .update(driverUpdate)
    .eq('id', driverProfileId)
  if (driverError) throw driverError

  try {
    await writeAudit(
      'driver.contact_update',
      'driver_profiles',
      driverProfileId,
      {
        first_name: account.first_name,
        last_name: account.last_name,
        phone: account.phone,
        city: current.city,
      },
      {
        first_name: profileUpdate.first_name,
        last_name: profileUpdate.last_name,
        phone: profileUpdate.phone,
        city: driverUpdate.city,
      },
      null,
    )
  } catch {
    throw auditFailedError()
  }
}

// ------------------------------------------------- driver create/delete --

/** Plain-language notice when migration 0025 has not been applied. */
export const ADMIN_DRIVER_NOT_APPLIED_NOTICE =
  'Admin-created driver accounts are not set up yet — migration 0025 has not been applied to the database.'

/**
 * True when a Supabase error means migration 0025 has not been
 * applied yet: the create_admin_driver() function does not exist.
 * Same detection pattern as isDecideKycNotAppliedError() in
 * kycData.ts (PostgREST PGRST202: function not found in the schema
 * cache).
 */
function isCreateAdminDriverNotAppliedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const record = err as { code?: unknown; message?: unknown }
  if (record.code === 'PGRST202') return true
  const message = String(record.message ?? '')
  return (
    /could not find the function/i.test(message) &&
    /create_admin_driver/.test(message)
  )
}

export interface CreateAdminDriverInput {
  firstName: string
  lastName: string
  email: string
  phone: string
  postalCode: string
  location: string
  /** The password the admin sets for the driver (6+ characters,
   *  same rule as the Register form). It is passed to the RPC,
   *  which hashes it server-side — it is never stored, logged or
   *  emailed. The admin shares it with the driver themself. */
  password: string
  /** Profile picture file (JPEG/PNG, max 10 MB), or null when the
   *  admin adds no picture — the portal then shows the driver's
   *  first initial, as it does for self-signed-up drivers. */
  profilePicture: File | null
}

export interface CreatedAdminDriver {
  /** driver_profiles.id of the new driver record. */
  driverId: string
  /** Supabase Auth user id of the new driver. */
  userId: string
  email: string
}

/**
 * Create a whole driver account from the Control Center.
 * Requires drivers.approve, checked FIRST.
 *
 * ADMIN-CREATED DRIVERS SKIP KYC (migration 0025, 2026-12-09):
 * the RPC creates the Auth user (password hashed server-side with
 * pgcrypto crypt, bcrypt), the profiles row and the driver_profiles
 * row with status 'approved' and kyc_exempt = true, in one
 * transaction, plus one 'driver.create' audit row. The driver goes
 * straight to the Driver Portal — no KYC application, no
 * under-review page, no waitlist. The self-signup + KYC flow is
 * untouched: a driver who signs up through Register still has
 * kyc_exempt = false and does the normal 4-step KYC.
 *
 * The profile picture is uploaded first (the new Auth user id is
 * generated client-side so the file can go into that driver's
 * folder in the driver-profile-pictures bucket), and its storage
 * path is passed to the RPC. When no picture is chosen the
 * account is created without one. The password is never emailed:
 * the admin shares it with the driver themself — send the
 * account-ready email with sendAdminCreatedDriverEmail() after
 * this succeeds (it carries no password).
 *
 * When migration 0025 has not been applied yet, the call fails
 * with a plain-language "not set up yet" notice instead of a
 * database error. A picture uploaded before a failed RPC call is
 * orphaned in storage (nothing references it) — harmless.
 */
export async function createAdminDriver(
  input: CreateAdminDriverInput,
): Promise<CreatedAdminDriver> {
  await requirePermission('drivers.approve')
  const firstName = input.firstName.trim()
  const lastName = input.lastName.trim()
  const email = input.email.trim()
  const phone = input.phone.trim()
  const postalCode = input.postalCode.trim()
  const location = input.location.trim()
  const password = input.password
  if (!firstName || !lastName) {
    throw new Error('Enter the driver’s first and last name.')
  }
  if (email.indexOf('@') < 1) {
    throw new Error('Enter a valid email address.')
  }
  if (!phone) {
    throw new Error('Enter the driver’s mobile phone number.')
  }
  if (!postalCode) {
    throw new Error('Enter the driver’s zip code.')
  }
  if (!location) {
    throw new Error('Enter the driver’s location.')
  }
  if (password.length < 6) {
    throw new Error('Choose a password of 6 or more characters.')
  }

  const userId = crypto.randomUUID()

  let picturePath: string | null = null
  if (input.profilePicture) {
    const file = input.profilePicture
    if (
      !ALLOWED_PROFILE_PICTURE_TYPES.includes(
        file.type as (typeof ALLOWED_PROFILE_PICTURE_TYPES)[number],
      )
    ) {
      throw new Error('The profile picture must be a JPEG or PNG image.')
    }
    if (file.size > MAX_PROFILE_PICTURE_SIZE) {
      throw new Error(
        'That picture is larger than 10 MB. Upload a smaller file.',
      )
    }
    picturePath = `${userId}/profile-picture-${Date.now()}-${sanitiseFileName(file.name)}`
    const { error: uploadError } = await supabase.storage
      .from(DRIVER_PROFILE_PICTURES_BUCKET)
      .upload(picturePath, file, { upsert: true })
    if (uploadError) throw uploadError
  }

  const { data, error } = await supabase.rpc('create_admin_driver', {
    p_user_id: userId,
    p_first_name: firstName,
    p_last_name: lastName,
    p_email: email,
    p_phone: phone,
    p_postal_code: postalCode,
    p_location: location,
    p_profile_picture_path: picturePath,
    p_password: password,
  })
  if (error) {
    if (isCreateAdminDriverNotAppliedError(error)) {
      throw new Error(ADMIN_DRIVER_NOT_APPLIED_NOTICE)
    }
    throw error
  }
  // The RPC raises when any write fails — but verify the round
  // trip here too, so a silent failure can never report success.
  if (!data?.driver_id) {
    throw new Error('The driver account was not created. Try again.')
  }
  return {
    driverId: data.driver_id as string,
    userId: data.user_id as string,
    email: data.email as string,
  }
}

export interface AdminCreatedDriverEmailInput {
  /** The driver's email, from the form — never guessed. */
  email: string | null
  /** First name for the greeting, or the email when unknown. */
  name: string
}

/**
 * Email a driver created by an admin that their account is ready.
 * Best-effort and never throws: call it AFTER createAdminDriver()
 * succeeds, so a failed email never rolls back or blocks the
 * creation, and the caller reports the outcome (emailResultNote)
 * next to its own success message. The email carries NO password
 * — the admin shares the password with the driver themself.
 */
export async function sendAdminCreatedDriverEmail(
  input: AdminCreatedDriverEmailInput,
): Promise<EmailSendResult> {
  return sendDecisionEmail(
    input.email ? { email: input.email, name: input.name } : null,
    'Your Toggle Driver account is ready',
    [
      `Hi ${input.name},`,
      'Your Toggle Driver account has been created. You can sign in now with your email address and the password shared with you.',
      'You can change your password anytime from your Profile in the Driver Portal.',
    ],
  )
}

/**
 * Delete a driver record. Requires drivers.approve, checked FIRST.
 * A reason is required. An admin cannot delete their own driver
 * record.
 *
 * Soft delete (default): sets deleted_at (migration 0016) and status
 * 'deactivated'. The row and all of its history (assignments,
 * earnings, payouts, tickets, offers) are retained; the driver is
 * excluded from the admin driver list by default. This is the path
 * to use whenever the driver has done any work on the platform.
 *
 * Hard delete (hardDelete = true): deletes the driver_profiles row.
 * Only possible when the driver has NO linked operational history —
 * no assignments, earnings, payouts, tickets or offer responses.
 * The client checks that first, and migration 0016 enforces the
 * same rule server-side, so a direct API delete of a driver with
 * history is refused by the database too. Deleting the row
 * cascade-deletes the driver's application rows (documents,
 * vehicles, payout account, availability) with it.
 *
 * Neither path deletes the Supabase Auth user row: the Auth Admin
 * API is unusable with the stored key, and client code has no way
 * to remove an Auth user. To remove the login itself, an operator
 * must delete the user in the Supabase dashboard (Authentication →
 * Users → delete the user); that cascade-deletes the profiles row
 * and, through it, the driver_profiles row. One audit row
 * (driver.delete / driver.delete_hard) is written either way.
 */
export async function deleteDriverAccount(
  driverProfileId: string,
  reason: string,
  hardDelete = false,
): Promise<{ hardDeleted: boolean }> {
  const trimmedReason = reason.trim()
  if (!trimmedReason) {
    throw new Error('A reason is required to delete a driver record.')
  }
  await requirePermission('drivers.approve')
  const adminId = await currentAdminId()

  const { data: current, error } = await supabase
    .from('driver_profiles')
    .select('*')
    .eq('id', driverProfileId)
    .single()
  if (error) throw error
  if (current.user_id === adminId) {
    throw new Error('You cannot delete your own driver record.')
  }

  if (hardDelete) {
    const checks = await Promise.all([
      supabase
        .from('delivery_assignments')
        .select('id', { count: 'exact', head: true })
        .eq('driver_id', driverProfileId),
      supabase
        .from('driver_earnings')
        .select('id', { count: 'exact', head: true })
        .eq('driver_id', driverProfileId),
      supabase
        .from('payouts')
        .select('id', { count: 'exact', head: true })
        .eq('driver_id', driverProfileId),
      supabase
        .from('support_tickets')
        .select('id', { count: 'exact', head: true })
        .eq('driver_id', driverProfileId),
      supabase
        .from('offer_responses')
        .select('id', { count: 'exact', head: true })
        .eq('driver_id', driverProfileId),
    ])
    for (const check of checks) {
      if (check.error) throw check.error
    }
    const hasHistory = checks.some((c) => (c.count ?? 0) > 0)
    if (hasHistory) {
      throw new Error(
        'This driver has assignments, earnings, payouts, tickets or offer responses on record, so the driver record cannot be hard-deleted. Use the soft delete instead — it keeps the history and removes the driver from the active list.',
      )
    }
    const { error: deleteError } = await supabase
      .from('driver_profiles')
      .delete()
      .eq('id', driverProfileId)
    if (deleteError) throw deleteError
    try {
      await writeAudit(
        'driver.delete_hard',
        'driver_profiles',
        driverProfileId,
        { status: current.status },
        null,
        trimmedReason,
      )
    } catch {
      throw auditFailedError()
    }
    return { hardDeleted: true }
  }

  const { error: updateError } = await supabase
    .from('driver_profiles')
    .update({
      status: 'deactivated',
      deleted_at: new Date().toISOString(),
    })
    .eq('id', driverProfileId)
  if (updateError) throw updateError
  try {
    await writeAudit(
      'driver.delete',
      'driver_profiles',
      driverProfileId,
      { status: current.status, deleted_at: null },
      { status: 'deactivated', deleted_at: 'set' },
      trimmedReason,
    )
  } catch {
    throw auditFailedError()
  }
  return { hardDeleted: false }
}

/**
 * Undo a soft delete: clears deleted_at and returns the driver to
 * 'under_review' so an admin can review them again with
 * reviewDriver(). Requires drivers.approve, checked FIRST. One
 * audit row (driver.restore).
 */
export async function restoreDriverAccount(
  driverProfileId: string,
): Promise<DriverProfileRow> {
  await requirePermission('drivers.approve')
  const { data: current, error } = await supabase
    .from('driver_profiles')
    .select('*')
    .eq('id', driverProfileId)
    .single()
  if (error) throw error
  if (!current.deleted_at && current.status !== 'deactivated') {
    throw new Error('This driver record is not deleted.')
  }
  const { data: updated, error: updateError } = await supabase
    .from('driver_profiles')
    .update({ status: 'under_review', deleted_at: null })
    .eq('id', driverProfileId)
    .select()
    .single()
  if (updateError) throw updateError
  try {
    await writeAudit(
      'driver.restore',
      'driver_profiles',
      driverProfileId,
      { status: current.status, deleted_at: 'set' },
      { status: 'under_review', deleted_at: null },
      null,
    )
  } catch {
    throw auditFailedError()
  }
  return updated
}

// ------------------------------------------------------------ audit logs ---

export interface AuditLogFilter {
  /** Free text matched against action, target type and reason. */
  search?: string
  /** Exact action name, e.g. 'driver.approve'. */
  action?: string
  /** Inclusive start date (YYYY-MM-DD). */
  from?: string
  /** Inclusive end date (YYYY-MM-DD). */
  to?: string
}

/**
 * Audit rows, newest first. The first 100 matching rows are returned
 * (the Audit Logs page says so); text search is applied client-side
 * on the loaded page, date range and action filter in the query.
 */
export async function loadAuditLogs(
  filter: AuditLogFilter = {},
): Promise<AuditLogWithActor[]> {
  let query = supabase
    .from('audit_logs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(100)
  if (filter.action) query = query.eq('action', filter.action)
  if (filter.from) query = query.gte('created_at', `${filter.from}T00:00:00`)
  if (filter.to) query = query.lte('created_at', `${filter.to}T23:59:59`)
  const { data, error } = await query
  if (error) throw error

  let rows = await withActors(data ?? [])
  const search = filter.search?.trim().toLowerCase()
  if (search) {
    rows = rows.filter((row) => {
      const haystack = [
        row.log.action,
        row.log.target_type ?? '',
        row.log.reason ?? '',
        row.actorName,
        row.actorEmail ?? '',
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(search)
    })
  }
  return rows
}

/** Distinct action names seen in the audit log (for the filter list). */
export async function loadAuditActionNames(): Promise<string[]> {
  const { data, error } = await supabase
    .from('audit_logs')
    .select('action')
    .order('action')
    .limit(1000)
  if (error) throw error
  return [...new Set((data ?? []).map((r) => r.action))]
}

// ------------------------------------------------------------- documents ---

/** Short-lived signed URL (60 seconds) to view a private document. */
export async function signedDocumentUrl(
  bucket: string,
  path: string,
): Promise<string | null> {
  const { data, error } = await supabase.storage
    .from(bucket)
    .createSignedUrl(path, 60)
  if (error) return null
  return data.signedUrl
}
