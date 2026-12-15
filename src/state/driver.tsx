// Driver portal session state (Stages 3–4).
//
// Signed-in state comes from the real Supabase session (getSession on
// mount + onAuthStateChange). setDriver only updates the local display
// profile — it never signs anyone in.
//
// Stage 4: the sample data is gone. This provider keeps auth/session
// handling, the toast, the driver display profile, the driver's
// driver_profiles.id (so pages can scope every query to the signed-in
// driver), the unread-notification count, and the online toggle —
// which now persists is_online to driver_availability. All offers,
// trips, earnings and notifications are loaded live by each page from
// src/lib/driverData.ts.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { User } from '@supabase/supabase-js'
import { getSession, onAuthStateChange, signOut as supabaseSignOut } from '../lib/supabase'
import { ensureDriverProfile, loadDriverDisplay, driverProfilePictureUrl } from '../lib/driverProfile'
import { loadAdminRolesAndPermissions } from '../lib/adminData'
import { getDriverId, loadAvailability, loadUnreadCount, setOnlineStatus } from '../lib/driverData'
import type { DriverProfile } from '../types'
export const emptyDriver: DriverProfile = {
  name: '',
  firstName: '',
  lastName: '',
  email: '',
  phone: '',
  city: '',
  zone: 'Riverside',
  vehicle: 'Sedan',
  profilePictureUrl: null,
}

interface DriverContextValue {
  driver: DriverProfile
  setDriver: (profile: Partial<DriverProfile>) => void
  /** True when a real Supabase session exists. */
  signedIn: boolean
  /** True until the first session check has finished. */
  authLoading: boolean
  /** Supabase Auth user id of the signed-in driver, or null. */
  userId: string | null
  /** driver_profiles.id of the signed-in driver, or null. Pages scope
   *  every query to this id — never to another driver's data. */
  driverId: string | null
  signOut: () => Promise<void>
  /** Online (TOGGLE NOW) state, persisted to driver_availability. */
  online: boolean
  setOnline: (online: boolean) => void
  unreadCount: number
  refreshUnreadCount: () => void
  toast: string
  flash: (message: string) => void
  /** Admin role names for the signed-in user, as loaded by
   *  applySession — null while unknown (not yet loaded, or the load
   *  failed). Login reads this instead of spending a second round
   *  trip on loadAdminRolesAndPermissions; null means "load them
   *  yourself". */
  roles: string[] | null
}

// Exported for the screenshot preview harness (and any future
// harness): it provides a mock driver value so portal components
// that call useDriver() can render without a live Supabase
// session. Production code always goes through DriverProvider.
export const DriverContext =
  createContext<DriverContextValue | null>(null)

export function DriverProvider({ children }: { children: ReactNode }) {
  const [driver, setDriverState] = useState<DriverProfile>(emptyDriver)
  const [signedIn, setSignedIn] = useState(false)
  const [authLoading, setAuthLoading] = useState(true)
  const [userId, setUserId] = useState<string | null>(null)
  const [driverId, setDriverId] = useState<string | null>(null)
  const [online, setOnlineState] = useState(false)
  const [unreadCount, setUnreadCount] = useState(0)
  const [roles, setRoles] = useState<string[] | null>(null)
  const [toast, setToast] = useState('')
  const toastTimer = useRef<number | undefined>(undefined)
  const userIdRef = useRef<string | null>(null)

  const flash = useCallback((message: string) => {
    setToast(message)
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 3200)
  }, [])

  const setDriver = useCallback((profile: Partial<DriverProfile>) => {
    setDriverState((prev) => {
      const next = { ...prev, ...profile }
      next.name = `${next.firstName} ${next.lastName}`.trim() || next.name
      return next
    })
    // setDriver only updates the local display profile. It does NOT
    // sign anyone in — signedIn comes from the real Supabase session.
  }, [])

  const refreshUnreadCount = useCallback(() => {
    const id = userIdRef.current
    if (!id) return
    void loadUnreadCount(id)
      .then(setUnreadCount)
      .catch(() => undefined)
  }, [])

  // Users whose profile rows have already been ensured this session,
  // so a token refresh does not repeat the (idempotent) upsert.
  const ensuredFor = useRef<Set<string>>(new Set())

  // The first session check is not "done" until the session has
  // actually been applied (userId / driverId set, or cleared when
  // signed out). Clearing authLoading any earlier lets the driver
  // pages mount while driverId is still null, and their loaders
  // throw "You need to sign in." for a signed-in user — the
  // Stage 12 retest saw the driver home flash exactly that on
  // first load after login (retry loaded it).
  const authResolved = useRef(false)
  const resolveAuth = useCallback(() => {
    if (!authResolved.current) {
      authResolved.current = true
      setAuthLoading(false)
    }
  }, [])

  // 10s fallback so a hung session apply never holds the loading
  // state forever. Re-armed whenever the loading gate is re-armed
  // (sign-in), because the mount-time fallback may already have
  // fired by then.
  const authFallbackTimer = useRef<number | undefined>(undefined)
  const armAuthFallback = useCallback(() => {
    window.clearTimeout(authFallbackTimer.current)
    authFallbackTimer.current = window.setTimeout(() => {
      resolveAuth()
    }, 10000)
  }, [resolveAuth])

  /** Apply a Supabase session to local state. */
  const applySession = useCallback(
    async (user: User | null, ensureRows: boolean, rearmLoading = false) => {
      if (!user) {
        setSignedIn(false)
        setUserId(null)
        userIdRef.current = null
        setDriverId(null)
        setDriverState(emptyDriver)
        setOnlineState(false)
        setUnreadCount(0)
        setRoles(null)
        return
      }
      if (rearmLoading) {
        // Sign-in flash fix: the first page-load check already
        // cleared authLoading while signed out, and Login navigates
        // to /driver immediately after signInWithPassword. Re-arm
        // the loading gate so RequireAuth holds "Loading…" until
        // this call has set driverId — otherwise DashboardHome
        // mounts with driverId still null and throws
        // "You need to sign in." (the Stage 12 retest saw exactly
        // that flash). Only this call's .finally() clears it again.
        // Never re-armed for TOKEN_REFRESHED / USER_UPDATED — that
        // would flash "Loading…" on every token refresh.
        authResolved.current = false
        setAuthLoading(true)
        armAuthFallback()
      }
      setSignedIn(true)
      setUserId(user.id)
      userIdRef.current = user.id
      // Best-effort: make sure the driver's rows exist, then load the
      // display info (name, phone, city, zone, vehicle) for the
      // sidebar/topbar, the driver_profiles.id for scoped queries, the
      // saved online state and the unread count. If any of these fail,
      // the portal keeps working on its defaults and the pages retry
      // on their own.
      //
      // Load order (2026-12-07): the roles check must stay first —
      // it decides whether ensureDriverProfile runs — and ensure must
      // finish before the loads below, because it creates the rows
      // they read for a brand-new driver. After that, the three
      // independent loads run TOGETHER in one Promise.all instead of
      // one after another: display info, driver id (with the saved
      // online state chained on the id), and the unread count. That
      // used to be up to four sequential round trips here on top of
      // the roles/ensure checks — six in a row on the sign-in path —
      // which is what made sign-in feel slow on a weak connection.
      // The authLoading gate is unchanged: it still only clears once
      // this whole apply has finished (see resolveAuth), so the
      // driver pages still never mount with driverId null.
      //
      // Stage 12 fix (item 16): do NOT create a driver profile for
      // admin accounts. ensureDriverProfile() used to run for every
      // signer, so each admin sign-in created a Pending driver
      // application for that admin. Admins never get a driver_profiles
      // row from sign-in; a real driver's profile is created lazily
      // at the KYC application form instead
      // (src/pages/driver/KycApplication.tsx calls
      // ensureDriverProfile when the form loads), so this sign-in
      // path never touches driver_profiles for an admin.
      try {
        if (ensureRows && !ensuredFor.current.has(user.id)) {
          ensuredFor.current.add(user.id)
          const fetched = await loadAdminRolesAndPermissions(
            user.id,
          ).catch(() => null)
          // Roles are shared with Login through context, so it does
          // not spend a second round trip deciding /admin vs
          // /driver. A failed load stays null (unknown) rather than
          // masquerading as "not an admin" — Login then loads the
          // roles itself, as it used to.
          const fetchedRoles = fetched?.roles ?? null
          setRoles(fetchedRoles)
          if ((fetchedRoles ?? []).length === 0) {
            await ensureDriverProfile(user)
          }
        }
        // The saved online state needs the driver id, so it chains
        // on the id lookup and runs alongside the other two loads
        // instead of waiting for them. A failed availability read
        // is best-effort (offline default) and must not throw the
        // whole apply into the retry below — the id itself is
        // already known by then.
        const idAndAvailability = getDriverId(user.id).then(
          async (id) => ({
            id,
            availability: id
              ? await loadAvailability(id).catch(() => null)
              : null,
          }),
        )
        const [display, { id, availability }, unread] =
          await Promise.all([
            loadDriverDisplay(user),
            idAndAvailability,
            loadUnreadCount(user.id),
          ])
        // Profile picture (migration 0025): resolve the short-lived
        // signed URL best-effort — a failure leaves the previous
        // value (or null) and the avatar falls back to the first
        // initial.
        const pictureUrl = display.profilePicturePath
          ? await driverProfilePictureUrl(display.profilePicturePath).catch(
              () => null,
            )
          : null
        setDriverState((prev) => ({
          ...prev,
          firstName: display.firstName || prev.firstName,
          lastName: display.lastName || prev.lastName,
          name:
            `${display.firstName} ${display.lastName}`.trim() || prev.name,
          email: display.email || prev.email,
          phone: display.phone || prev.phone,
          city: display.city || prev.city,
          zone: display.zone || prev.zone,
          vehicle: display.vehicle || prev.vehicle,
          profilePictureUrl: pictureUrl ?? prev.profilePictureUrl,
        }))
        setDriverId(id)
        setOnlineState(availability?.is_online ?? false)
        setUnreadCount(unread)
      } catch {
        // Live profile loading is best-effort; the portal keeps working
        // on its defaults and the onboarding pages retry on their own.
        //
        // Sign-in flash fix: if getDriverId (or an earlier step) threw,
        // driverId stays null and every driver page throws
        // "You need to sign in." with no recovery. Retry the id lookup
        // once on its own — a transient failure must not leave the
        // driver stranded. If the retry also fails, the pages keep
        // their existing retry behaviour.
        try {
          const retryId = await getDriverId(user.id)
          if (retryId) {
            const availability = await loadAvailability(retryId).catch(
              () => null,
            )
            setDriverId(retryId)
            setOnlineState(availability?.is_online ?? false)
          }
        } catch {
          // Still best-effort; nothing further to do here.
        }
      }
    },
    [armAuthFallback],
  )

  useEffect(() => {
    let cancelled = false
    // Fallback: if the first session apply ever hangs, stop
    // holding the loading state after 10s — the pages retry on
    // their own. The normal path resolves in well under a second.
    armAuthFallback()
    getSession()
      .then((session) => {
        if (cancelled) return
        void applySession(session?.user ?? null, true).finally(() => {
          if (!cancelled) resolveAuth()
        })
      })
      .catch(() => {
        if (!cancelled) resolveAuth()
      })
    const unsubscribe = onAuthStateChange((event, session) => {
      if (cancelled) return
      if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') {
        // Re-arm the loading gate (see applySession): on sign-in the
        // first page-load check has already cleared authLoading, so
        // without this the driver pages mount before driverId lands.
        // TOKEN_REFRESHED / USER_UPDATED deliberately do NOT re-arm.
        void applySession(session?.user ?? null, true, true).finally(() => {
          if (!cancelled) resolveAuth()
        })
      } else if (event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
        void applySession(session?.user ?? null, false)
      } else if (event === 'SIGNED_OUT') {
        void applySession(null, false).finally(() => {
          if (!cancelled) resolveAuth()
        })
      }
    })
    return () => {
      cancelled = true
      window.clearTimeout(authFallbackTimer.current)
      unsubscribe()
    }
  }, [applySession, armAuthFallback, resolveAuth])

  const signOut = useCallback(async () => {
    try {
      await supabaseSignOut()
    } catch {
      // Still clear local state even if the server call fails.
    }
    setSignedIn(false)
    setUserId(null)
    userIdRef.current = null
    setDriverId(null)
    setDriverState(emptyDriver)
    setOnlineState(false)
    setUnreadCount(0)
    setRoles(null)
  }, [])

  /**
   * TOGGLE NOW toggle. Updates local state immediately and persists
   * is_online to driver_availability. Availability is driver-facing
   * only — it never triggers automatic assignment; assignments are
   * made manually by dispatch (Stage 5+).
   */
  const setOnline = useCallback(
    (next: boolean) => {
      setOnlineState(next)
      if (!driverId) return
      void setOnlineStatus(driverId, next).catch(() => {
        // Keep the local toggle; the Availability section in Profile
        // shows the saved value and can retry the save.
      })
    },
    [driverId],
  )

  const value: DriverContextValue = {
    driver,
    setDriver,
    signedIn,
    authLoading,
    userId,
    driverId,
    signOut,
    online,
    setOnline,
    unreadCount,
    refreshUnreadCount,
    toast,
    flash,
    roles,
  }

  return (
    <DriverContext.Provider value={value}>{children}</DriverContext.Provider>
  )
}

export function useDriver(): DriverContextValue {
  const ctx = useContext(DriverContext)
  if (!ctx) throw new Error('useDriver must be used inside DriverProvider')
  return ctx
}
