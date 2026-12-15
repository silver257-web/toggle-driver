// Contact form data layer — Stage 12 fix (F1).
//
// The public Contact form used to only set local state and tell the
// visitor their message had been received, while the message itself
// was discarded: there was no table and no endpoint for it. Migration
// 0009 adds public.contact_messages; this module is the only writer
// and reader for it.
//
// * submitContactMessage() inserts via the anon client — the form is
//   public and unauthenticated, so no permission check is possible
//   or needed. The table's CHECK constraint refuses empty fields
//   and non-email addresses; this function validates the same rules
//   client-side first so the visitor gets a plain-language message.
//   No audit row is written for a submission: audit_action() records
//   auth.uid() and there is no signed-in actor here (and migration
//   0010 now refuses non-admin audit inserts anyway).
// * listContactMessages() / markContactMessageRead() /
//   markContactMessageResolved() are admin triage (support.manage,
//   the same permission as support tickets). Each triage write checks
//   the permission FIRST and writes exactly one audit row; if the
//   audit write fails after the update saved, it throws the
//   "saved but NOT recorded" error.

import { supabase } from './supabase'
import type { ContactMessageRow } from './database.types'
import {
  auditFailedError,
  currentAdminId,
  requirePermission,
  writeAudit,
} from './adminData'

export interface ContactMessageInput {
  name: string
  email: string
  message: string
}

/** Validate a contact submission client-side. Returns the first
 *  problem in plain language, or null when the input is valid. */
export function validateContactMessage(
  input: ContactMessageInput,
): string | null {
  if (!input.name.trim()) return 'Enter your name.'
  const email = input.email.trim()
  if (!email) return 'Enter your email address.'
  if (email.indexOf('@') < 1) return 'Enter a valid email address.'
  if (!input.message.trim()) return 'Write your message first.'
  return null
}

/**
 * Submit a message from the public Contact form. No sign-in needed.
 * Insert-only: the row is NOT requested back (the anon policy allows
 * INSERT but not SELECT on contact_messages, so a select-back would
 * fail 401 for every anonymous visitor). Returns nothing; throws a
 * plain-language error when the message cannot be saved (including
 * when migration 0009 has not been applied yet — the table does not
 * exist, so the insert fails with a missing-table error instead of
 * pretending it was received).
 */
export async function submitContactMessage(
  input: ContactMessageInput,
): Promise<void> {
  const problem = validateContactMessage(input)
  if (problem) throw new Error(problem)
  const { error } = await supabase.from('contact_messages').insert({
    name: input.name.trim(),
    email: input.email.trim(),
    message: input.message.trim(),
  })
  if (error) {
    if (
      (error as { code?: unknown }).code === 'PGRST205' ||
      String(
        (error as { message?: unknown }).message ?? '',
      ).includes('Could not find the table')
    ) {
      throw new Error(
        'Your message could not be sent — the contact inbox has not been set up yet. Try again later or contact us another way.',
      )
    }
    throw new Error(
      'Your message could not be sent. Try again, or contact us another way.',
    )
  }
}

/** All contact messages, newest first. Requires support.manage. */
export async function listContactMessages(): Promise<ContactMessageRow[]> {
  await requirePermission('support.manage')
  const { data, error } = await supabase
    .from('contact_messages')
    .select('*')
    .order('created_at', { ascending: false })
  if (error) throw error
  return (data ?? []) as ContactMessageRow[]
}

/**
 * Mark a message read. Requires support.manage. One audit row
 * (contact_message.read).
 */
export async function markContactMessageRead(
  messageId: string,
): Promise<ContactMessageRow> {
  await requirePermission('support.manage')
  const { data, error } = await supabase
    .from('contact_messages')
    .update({ is_read: true })
    .eq('id', messageId)
    .select()
    .single()
  if (error) throw error
  try {
    await writeAudit(
      'contact_message.read',
      'contact_messages',
      messageId,
      { is_read: false },
      { is_read: true },
      null,
    )
  } catch {
    throw auditFailedError()
  }
  return data
}

/**
 * Mark a message resolved (the admin has dealt with it). Requires
 * support.manage. Sets resolved_at / resolved_by and writes one
 * audit row (contact_message.resolve).
 */
export async function markContactMessageResolved(
  messageId: string,
): Promise<ContactMessageRow> {
  await requirePermission('support.manage')
  const adminId = await currentAdminId()
  const { data, error } = await supabase
    .from('contact_messages')
    .update({
      is_read: true,
      resolved_at: new Date().toISOString(),
      resolved_by: adminId,
    })
    .eq('id', messageId)
    .select()
    .single()
  if (error) throw error
  try {
    await writeAudit(
      'contact_message.resolve',
      'contact_messages',
      messageId,
      { resolved_at: null },
      { resolved_at: data.resolved_at },
      null,
    )
  } catch {
    throw auditFailedError()
  }
  return data
}
