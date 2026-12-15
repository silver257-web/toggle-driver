// Admin session state (Stage 5).
//
// Loads the signed-in user's active admin roles and their permissions
// once per session and caches them, so admin pages do not refetch on
// every render or remount. The roles come from admin_roles (own rows,
// is_active) and the permissions from admin_permissions for those
// roles (loadAdminRolesAndPermissions in src/lib/adminData.ts).
//
// The cache is read synchronously during render, not in an effect:
// the RequireAdmin gate loads and caches the roles before it lets
// the admin layout/pages mount, so their first paint already has
// the right nav and permission buttons — no empty-nav flash while
// a second hook instance catches up (Ann, 2026-12-11).

import { useEffect, useState } from 'react'
import { useDriver } from '../state/driver'
import { loadAdminRolesAndPermissions } from '../lib/adminData'

// Per-session cache keyed by Auth user id: a token refresh or a
// remount reuses the loaded roles instead of querying again.
const cache = new Map<string, { roles: string[]; permissions: string[] }>()

export interface AdminState {
  /** True when the signed-in user has at least one active admin role. */
  isAdmin: boolean
  /** Active role names, e.g. ['super_admin']. */
  roles: string[]
  /** Permissions from all active roles, de-duplicated. */
  permissions: string[]
  hasPermission: (perm: string) => boolean
  /** True until the first roles load has finished. */
  adminLoading: boolean
}

export function useAdmin(): AdminState {
  const { userId, authLoading } = useDriver()
  // Roles loaded by this instance, tagged with the user they
  // belong to so a sign-in switch never shows the previous
  // user's roles for a render.
  const [loaded, setLoaded] = useState<{
    userId: string
    roles: string[]
    permissions: string[]
  } | null>(null)
  const [failedFor, setFailedFor] = useState<string | null>(null)

  useEffect(() => {
    if (authLoading || !userId) return
    if (cache.has(userId) || failedFor === userId) return
    let cancelled = false
    loadAdminRolesAndPermissions(userId)
      .then((result) => {
        cache.set(userId, result)
        if (!cancelled) setLoaded({ userId, ...result })
      })
      .catch(() => {
        // A failed roles load means "not an admin" to the guard —
        // the pages retry on their own and show the real error.
        if (!cancelled) setFailedFor(userId)
      })
    return () => {
      cancelled = true
    }
  }, [userId, authLoading, failedFor])

  const current =
    loaded?.userId === userId
      ? loaded
      : userId
        ? (cache.get(userId) ?? null)
        : null
  const roles = current?.roles ?? []
  const permissions = current?.permissions ?? []
  const adminLoading =
    authLoading ||
    (Boolean(userId) && current === null && failedFor !== userId)

  return {
    isAdmin: roles.length > 0,
    roles,
    permissions,
    hasPermission: (perm: string) => permissions.includes(perm),
    adminLoading,
  }
}
