// Roles & Permissions (Stage 5) — the six admin roles, their current
// permissions, who holds each role, and grant/revoke.
//
// Viewing requires an admin role. Changing anything requires
// roles.manage — controls are disabled with a plain note when the
// signed-in admin lacks it. Only a Super Admin may grant or revoke
// the super_admin role itself (enforced in src/lib/adminData.ts).
// Permissions support.manage / notifications.manage / tracking.manage /
// reports.view are enforced in the admin UI / data layer only — no RLS
// policy references them (see docs/BACKEND.md).

import { useState } from 'react'
import { useAdmin } from '../../hooks/useAdmin'
import { useLiveData } from '../../hooks/useLiveData'
import {
  ADMIN_ROLES,
  PERMISSION_DESCRIPTIONS,
  ROLE_DISPLAY_NAMES,
  ROLE_PERMISSION_MATRIX,
  UI_ONLY_PERMISSIONS,
  createStaffAccount,
  findProfileByEmail,
  grantRole,
  loadActiveAdmins,
  loadRolesAndPermissions,
  revokeRole,
  seedDefaultRolePermissions,
  setRolePermission,
  type AdminWithAccount,
  type RoleWithPermissions,
} from '../../lib/adminData'
import { formatDateTime, friendlyError } from '../../lib/format'
import { useDriver } from '../../state/driver'
import Field from '../../components/Field'
import PillButton from '../../components/PillButton'
import LoadingScreen from '../../components/LoadingScreen'

export default function Roles() {
  const { userId } = useDriver()
  const { hasPermission, roles: myRoles } = useAdmin()
  const canManageRoles = hasPermission('roles.manage')

  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [formError, setFormError] = useState('')
  const [grantEmail, setGrantEmail] = useState('')
  const [grantRoleName, setGrantRoleName] = useState<string>('driver_support')

  // Create staff user form (KYC build) — same two-step flow as the
  // driver create form: the person signs up first, then the role is
  // granted here. When no account exists yet, the invitation is
  // recorded and nothing is granted.
  const [staffEmail, setStaffEmail] = useState('')
  const [staffRoleName, setStaffRoleName] = useState<string>(
    'driver_support',
  )

  const { data, loading, error, refresh } = useLiveData<{
    matrix: RoleWithPermissions[]
    admins: AdminWithAccount[]
  }>(
    async () => {
      const [matrix, admins] = await Promise.all([
        loadRolesAndPermissions(),
        loadActiveAdmins(),
      ])
      return { matrix, admins }
    },
    [],
    'Could not load roles and permissions. Try again.',
  )

  async function runAction(
    work: () => Promise<unknown>,
    successMessage: string,
  ) {
    setBusy(true)
    setFormError('')
    setMessage('')
    try {
      await work()
      setMessage(successMessage)
      await refresh()
    } catch (err) {
      setFormError(
        friendlyError(err, 'Could not save that change. Try again.'),
      )
    } finally {
      setBusy(false)
    }
  }

  async function onGrant() {
    if (!userId) return
    const email = grantEmail.trim()
    if (!email) {
      setFormError('Enter the email address of the person to make an admin.')
      return
    }
    await runAction(async () => {
      const profile = await findProfileByEmail(email)
      if (!profile) {
        throw new Error(
          'No account exists for that email. The person needs to register and sign in once first.',
        )
      }
      await grantRole(profile.id, grantRoleName, userId)
    }, `Granted the ${ROLE_DISPLAY_NAMES[grantRoleName as keyof typeof ROLE_DISPLAY_NAMES] ?? grantRoleName} role to ${email}.`)
  }

  async function onCreateStaff() {
    const email = staffEmail.trim()
    if (!email) {
      setFormError('Enter the email address of the person to make a staff user.')
      return
    }
    await runAction(
      () =>
        createStaffAccount({ email, role: staffRoleName }),
      `Created the staff user ${email} with the ${ROLE_DISPLAY_NAMES[staffRoleName as keyof typeof ROLE_DISPLAY_NAMES] ?? staffRoleName} role.`,
    )
  }

  if (loading) {
    return (
      <section>
        <h1>Roles &amp; Permissions</h1>
        <p className="empty"><LoadingScreen size="sm" /></p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section>
        <h1>Roles &amp; Permissions</h1>
        <p className="error">{error || 'Could not load roles.'}</p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
      </section>
    )
  }

  const anyRoleUnseeded = data.matrix.some((r) => r.permissions.length === 0)
  const permissionsByRole = new Map(
    data.matrix.map((r) => [r.roleName, r.permissions]),
  )

  return (
    <section>
      <h1>Roles &amp; Permissions</h1>
      <p>
        Admin roles and what each role is allowed to do. Changing roles or
        permissions needs the roles.manage permission.
      </p>
      {!canManageRoles && (
        <p className="empty">
          You do not have the roles.manage permission, so role controls
          are disabled for you. Ask a Super Admin to grant it to your
          role.
        </p>
      )}
      {message && <p className="status-banner">{message}</p>}
      {formError && <p className="error">{formError}</p>}

      <h2 className="section-title">Roles</h2>
      {anyRoleUnseeded && (
        <div className="card">
          <p>
            At least one role has no permissions set up yet. Set up the
            default permissions for all roles.
          </p>
          <div className="offer-actions">
            <PillButton
              disabled={busy || !canManageRoles}
              onClick={() =>
                void runAction(
                  () => seedDefaultRolePermissions(),
                  'Default permissions set up for the roles that had none.',
                )
              }
            >
              Set up default permissions
            </PillButton>
          </div>
        </div>
      )}
      {ADMIN_ROLES.map((roleName) => {
        const displayName =
          ROLE_DISPLAY_NAMES[roleName as keyof typeof ROLE_DISPLAY_NAMES]
        const current = permissionsByRole.get(roleName) ?? []
        const defaults = ROLE_PERMISSION_MATRIX[roleName]
        const extra = current.filter((p) => !defaults.includes(p))
        const shown = [...new Set([...defaults, ...extra])]
        return (
          <div className="card" key={roleName}>
            <h3>{displayName}</h3>
            {current.length === 0 && (
              <p className="empty">
                No permissions set up for this role yet.
              </p>
            )}
            {shown.map((permission) => (
              <div key={permission} className="perm-row">
                <label className="agree">
                  <input
                    type="checkbox"
                    checked={current.includes(permission)}
                    disabled={busy || !canManageRoles}
                    onChange={(e) => {
                      void runAction(
                        () =>
                          setRolePermission(
                            roleName,
                            permission,
                            e.target.checked,
                          ),
                        e.target.checked
                          ? `Granted ${permission} to ${displayName}.`
                          : `Removed ${permission} from ${displayName}.`,
                      )
                    }}
                  />
                  <span>
                    <strong>{permission}</strong>
                    {UI_ONLY_PERMISSIONS.includes(permission)
                      ? ' (UI only — not enforced by RLS)'
                      : ''}
                    <br />
                    {PERMISSION_DESCRIPTIONS[permission] ??
                      'No description yet.'}
                  </span>
                </label>
              </div>
            ))}
          </div>
        )
      })}

      <h2 className="section-title">Current admins</h2>
      {data.admins.length === 0 && (
        <p className="empty">
          No admins yet. Grant the first role below — or run the
          first-admin SQL in docs/BACKEND.md.
        </p>
      )}
      {data.admins.map((item) => {
        const name =
          `${item.account?.first_name ?? ''} ${item.account?.last_name ?? ''}`.trim() ||
          item.account?.email ||
          'Unknown'
        const isOwnSuperAdmin =
          item.role.role_name === 'super_admin' &&
          !myRoles.includes('super_admin')
        return (
          <div className="card" key={item.role.id}>
            <h3>{name}</h3>
            <p className="offer-meta">
              {item.account?.email ?? '—'} •{' '}
              {ROLE_DISPLAY_NAMES[
                item.role.role_name as keyof typeof ROLE_DISPLAY_NAMES
              ] ?? item.role.role_name}
              {' • '}Granted {formatDateTime(item.role.granted_at)}
              {item.grantedByName
                ? ` by ${item.grantedByName}`
                : ''}
            </p>
            <div className="offer-actions">
              <button
                type="button"
                className="btn btn-ghost btn-inline"
                disabled={
                  busy || !canManageRoles || isOwnSuperAdmin
                }
                title={
                  isOwnSuperAdmin
                    ? 'Only a Super Admin can revoke the Super Admin role.'
                    : undefined
                }
                onClick={() =>
                  void runAction(
                    () => revokeRole(item.role.id),
                    `Revoked the role from ${name}.`,
                  )
                }
              >
                Revoke
              </button>
            </div>
          </div>
        )
      })}

      <h2 className="section-title">Grant a role</h2>
      <div className="card">
        <Field
          label="Email address"
          type="email"
          value={grantEmail}
          onChange={(e) => setGrantEmail(e.target.value)}
          placeholder="driver@example.com"
        />
        <label className="field">
          <span>Role</span>
          <select
            value={grantRoleName}
            onChange={(e) => setGrantRoleName(e.target.value)}
          >
            {ADMIN_ROLES.map((roleName) => (
              <option key={roleName} value={roleName}>
                {ROLE_DISPLAY_NAMES[
                  roleName as keyof typeof ROLE_DISPLAY_NAMES
                ]}
              </option>
            ))}
          </select>
        </label>
        <p className="field-hint">
          The person must already have an account — they need to have
          registered and signed in once. Only a Super Admin can grant the
          Super Admin role.
        </p>
        <div className="offer-actions">
          <PillButton
            disabled={busy || !canManageRoles || !grantEmail.trim()}
            onClick={() => void onGrant()}
          >
            Grant role
          </PillButton>
        </div>
      </div>

      <h2 className="section-title">Create staff user</h2>
      <div className="card">
        <p className="field-hint">
          Two steps, the same as creating a driver account: the person
          must already have an account — they sign up through the
          Register page, or an operator creates the Auth user in the
          Supabase dashboard first. This form then grants them the
          staff role. If no account exists for the email yet, nothing
          is granted and the invitation is recorded — ask the person to
          sign up first. A login cannot be created from here: creating
          an Auth user from client code is impossible (the Auth Admin
          API is unusable with the stored key, and a profiles row
          cannot be invented — it references the Auth user). Removing
          a login is done in the Supabase dashboard.
        </p>
        <Field
          label="Email address"
          type="email"
          value={staffEmail}
          onChange={(e) => setStaffEmail(e.target.value)}
          placeholder="person@example.com"
        />
        <label className="field">
          <span>Role</span>
          <select
            value={staffRoleName}
            onChange={(e) => setStaffRoleName(e.target.value)}
          >
            {ADMIN_ROLES.map((roleName) => (
              <option key={roleName} value={roleName}>
                {ROLE_DISPLAY_NAMES[
                  roleName as keyof typeof ROLE_DISPLAY_NAMES
                ]}
              </option>
            ))}
          </select>
        </label>
        <p className="field-hint">
          Only a Super Admin can grant the Super Admin role. Creating
          a staff user needs the roles.manage permission.
        </p>
        <div className="offer-actions">
          <PillButton
            disabled={busy || !canManageRoles || !staffEmail.trim()}
            onClick={() => void onCreateStaff()}
          >
            Create staff user
          </PillButton>
        </div>
      </div>
    </section>
  )
}
