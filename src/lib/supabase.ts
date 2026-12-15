// Supabase client — Stage 2 backend foundation, used by Stage 3 auth
// and onboarding.
//
// The client is configured from VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY
// (see .env.example). The publishable (anon) key is public by design: it
// ships in frontend code and is safe to expose, but it must NEVER be
// committed — it lives only in the local .env, which is gitignored. The
// service-role key must never appear in frontend code at all.
//
// Stage 3 wires real Supabase Auth (sign-up / confirm / login / password
// reset) and driver onboarding (profiles, driver_profiles, documents,
// vehicles) to these tables. Stage 4 wires the Driver Portal dashboard
// to live offers / trips / earnings through src/lib/driverData.ts.
// This module creates the client and exposes the session helpers the
// features need.
//
// Auth behaviour configured here (Supabase Auth):
// - persistSession: the session is stored in local storage and survives
//   page reloads; autoRefreshToken renews it before it expires.
// - detectSessionInUrl: email-verification and password-recovery links
//   sent by Supabase Auth are picked up from the URL automatically.
// - Email confirmation and password recovery themselves are Supabase
//   dashboard settings — see docs/BACKEND.md for what Ann must confirm.

import { createClient, type AuthChangeEvent, type Session, type SupabaseClient } from '@supabase/supabase-js'
import type { Database } from './database.types'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as
  | string
  | undefined

if (!supabaseUrl || !supabaseAnonKey) {
  // Fail loudly in development so a missing .env is never silent.
  // In production the client is still created below with empty values
  // only if both are missing is impossible to use; throw instead so a
  // misconfigured deploy cannot pretend to work.
  throw new Error(
    'Supabase is not configured: set VITE_SUPABASE_URL and ' +
      'VITE_SUPABASE_ANON_KEY in .env (see .env.example). ' +
      'No real data is loaded until then.',
  )
}

export const supabase: SupabaseClient<Database> = createClient<Database>(
  supabaseUrl,
  supabaseAnonKey,
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
    realtime: {
      // Realtime is enabled on the client for later stages (assignment and
      // delivery-status updates). Channels are only subscribed to once a
      // feature needs them, and RLS still applies to every row delivered.
      params: { eventsPerSecond: 10 },
    },
  },
)

/** True when the client was created with real env vars (always true at
 *  runtime, since missing vars throw above — kept as a guard for tests). */
export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey)

/** Current session, or null when nobody is signed in. */
export async function getSession() {
  const { data, error } = await supabase.auth.getSession()
  if (error) throw error
  return data.session
}

/** Current signed-in user, or null. */
export async function getCurrentUser() {
  const { data, error } = await supabase.auth.getUser()
  if (error) throw error
  return data.user
}

/**
 * Subscribe to auth state changes (sign-in, sign-out, token refresh).
 * Returns an unsubscribe function. Used from Stage 3 onwards.
 * (Typed explicitly: the library declares two onAuthStateChange
 * overloads — sync and async callbacks — and Parameters<> would pick
 * the async one, which rejects a plain void callback.)
 */
export function onAuthStateChange(
  callback: (event: AuthChangeEvent, session: Session | null) => void,
) {
  const { data } = supabase.auth.onAuthStateChange(callback)
  return () => data.subscription.unsubscribe()
}

/** Sign the current user out and clear the stored session. */
export async function signOut() {
  const { error } = await supabase.auth.signOut()
  if (error) throw error
}

export interface ConnectionCheck {
  ok: boolean
  /** 'session' when the auth check reached Supabase, 'error' otherwise. */
  checked: 'session' | 'error'
  /** True when a user is currently signed in. */
  signedIn: boolean
  message: string
}

/**
 * Harmless connectivity check: asks Supabase Auth for the current session.
 * Reads no table data and creates nothing. Used by the dev-mode check in
 * main.tsx and by future diagnostics. A fresh visitor is expected to get
 * ok: true with signedIn: false.
 */
export async function checkSupabaseConnection(): Promise<ConnectionCheck> {
  try {
    const { data, error } = await supabase.auth.getSession()
    if (error) {
      return {
        ok: false,
        checked: 'error',
        signedIn: false,
        message: `Supabase Auth error: ${error.message}`,
      }
    }
    return {
      ok: true,
      checked: 'session',
      signedIn: Boolean(data.session),
      message: data.session
        ? 'Connected to Supabase Auth; a session is active.'
        : 'Connected to Supabase Auth; no active session (signed out).',
    }
  } catch (err) {
    return {
      ok: false,
      checked: 'error',
      signedIn: false,
      message: `Could not reach Supabase: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
}
