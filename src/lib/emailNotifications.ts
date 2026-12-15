// Email copies of admin notifications (Resend, free plan).
//
// When an admin sends an in-app notification, a copy is also sent by
// email through the serverless function at
// /api/send-notification-email — but ONLY after the in-app
// notification rows are saved. The in-app notification is the source
// of truth: email failure NEVER fails the notification send, and a
// failed email is NEVER reported as sent. This helper never throws —
// every failure comes back as a result the caller can show plainly.
//
// The function needs the admin's Supabase access token (sent as a
// Bearer token; the function verifies it and checks is_admin()).
// When nobody is signed in, the email call is skipped silently — the
// in-app notification is still saved.
//
// When Resend is not configured yet (no key in Vercel), the
// function answers 503 { error: "not_configured" } and this helper
// reports 'not_configured' — "email isn't set up yet", not a crash.

import { supabase } from './supabase'

export const EMAIL_PORTAL_URL = 'https://toggledriver.delivery/'

/** Sign-in page, linked from decision emails (KYC, waitlist). */
export const LOGIN_URL = 'https://toggledriver.delivery/login'

export interface EmailRecipient {
  email: string
  name?: string
}

export type EmailSendStatus = 'sent' | 'not_configured' | 'failed' | 'skipped'

export interface EmailSendResult {
  status: EmailSendStatus
  sent: number
  failed: Array<{ email: string; reason: string }>
  /** Plain-language message for the admin, or null when skipped. */
  message: string | null
}

export interface NotificationEmailContent {
  subject: string
  text: string
  html: string
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Keep only recipients with a plausible email address. */
export function validEmailRecipients(
  recipients: EmailRecipient[],
): EmailRecipient[] {
  const seen = new Set<string>()
  const valid: EmailRecipient[] = []
  for (const recipient of recipients) {
    const email = recipient.email.trim().toLowerCase()
    if (!EMAIL_PATTERN.test(email) || seen.has(email)) continue
    seen.add(email)
    valid.push(
      recipient.name?.trim()
        ? { email, name: recipient.name.trim() }
        : { email },
    )
  }
  return valid
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Build the email for a notification: subject is the notification
 * title prefixed with "Toggle Driver", the text is the message plus a
 * one-line footer pointing drivers to the Driver Portal, and the HTML
 * part carries the same content. No tracking pixels, no marketing
 * copy, no links except the site URL.
 */
export function buildNotificationEmail(
  title: string,
  body: string | null,
): NotificationEmailContent {
  const cleanTitle = title.trim()
  const cleanBody = body?.trim() ?? ''
  const subject = `Toggle Driver: ${cleanTitle}`
  const footer =
    'This email is from Toggle Driver. Open the Driver Portal for details.'
  const text = cleanBody
    ? `${cleanBody}\n\n${footer}\n${EMAIL_PORTAL_URL}`
    : `${footer}\n${EMAIL_PORTAL_URL}`
  const html = [
    '<div style="font-family: sans-serif; color: #1a1a1a;">',
    `<p style="font-size: 18px; font-weight: bold;">${escapeHtml(cleanTitle)}</p>`,
    cleanBody
      ? `<p>${escapeHtml(cleanBody).replace(/\n/g, '<br>')}</p>`
      : '',
    `<p style="color: #555;">${escapeHtml(footer)}</p>`,
    `<p><a href="${EMAIL_PORTAL_URL}">${EMAIL_PORTAL_URL}</a></p>`,
    '</div>',
  ].join('')
  return { subject, text, html }
}

/** Plain-language sentence for the admin UI, or '' when skipped. */
export function emailResultNote(result: EmailSendResult): string {
  switch (result.status) {
    case 'skipped':
      return ''
    case 'sent': {
      const base = ` Email sent to ${result.sent} driver${result.sent === 1 ? '' : 's'}.`
      return result.failed.length > 0
        ? `${base} ${result.failed.length} email${result.failed.length === 1 ? '' : 's'} could not be sent.`
        : base
    }
    case 'not_configured':
      return " Email isn't set up yet — the in-app notification was saved. See the 'Email notifications (Resend)' section in docs/BACKEND.md to set it up."
    case 'failed':
      return ` The email copy could not be sent: ${result.message ?? 'Try again later.'}`
  }
}

/**
 * Plain-language sentence for the email copies of one action that
 * notified more than one driver — a reassignment emails the new
 * driver and the previous driver. Sent counts are summed; a failed
 * copy or an email setup that is not configured yet is reported
 * plainly; skipped results (no email on file) add nothing — the
 * in-app notification is the source of truth and was still saved.
 * Returns '' when every result was skipped.
 */
export function combinedEmailNote(results: EmailSendResult[]): string {
  const sent = results.reduce(
    (count, result) => count + (result.status === 'sent' ? result.sent : 0),
    0,
  )
  const failed = results.filter((result) => result.status === 'failed')
  const notConfigured = results.some(
    (result) => result.status === 'not_configured',
  )
  if (sent === 0 && failed.length === 0 && !notConfigured) return ''
  const parts: string[] = []
  if (sent > 0) {
    parts.push(`Email sent to ${sent} driver${sent === 1 ? '' : 's'}.`)
  }
  for (const result of failed) {
    parts.push(
      `An email copy could not be sent: ${result.message ?? 'Try again later.'}`,
    )
  }
  if (notConfigured) {
    parts.push(
      "Email isn't set up yet — the in-app notifications were saved.",
    )
  }
  return ` ${parts.join(' ')}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Type guard for a result returned by one of the email senders —
 * used by admin pages that run an action and then send an email in
 * the same step, so the page can append the email outcome to its
 * success message without knowing which action ran.
 */
export function isEmailSendResult(value: unknown): value is EmailSendResult {
  if (!isRecord(value)) return false
  return (
    typeof value.status === 'string' &&
    ['sent', 'not_configured', 'failed', 'skipped'].includes(value.status) &&
    typeof value.sent === 'number' &&
    Array.isArray(value.failed)
  )
}

/**
 * The shared send path: get the session token, POST the email to
 * the serverless function, and map the response to a result. Never
 * throws — no session, a network failure, a bad response or a
 * provider failure all come back as a result. The subject is sent
 * exactly as given; callers that want the "Toggle Driver: " prefix
 * add it themselves (see buildNotificationEmail).
 */
async function postEmail(
  recipients: EmailRecipient[],
  subject: string,
  text: string,
  html: string,
): Promise<EmailSendResult> {
  const valid = validEmailRecipients(recipients)
  if (valid.length === 0) {
    return { status: 'skipped', sent: 0, failed: [], message: null }
  }

  let accessToken: string | null = null
  try {
    const { data, error } = await supabase.auth.getSession()
    if (error) throw error
    accessToken = data.session?.access_token ?? null
  } catch {
    accessToken = null
  }
  // No session — skip the email call silently. The caller already
  // saved its decision; there is nothing to report.
  if (!accessToken) {
    return { status: 'skipped', sent: 0, failed: [], message: null }
  }

  let response: Response
  try {
    response = await fetch('/api/send-notification-email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        recipients: valid,
        subject,
        text,
        html,
      }),
    })
  } catch {
    return {
      status: 'failed',
      sent: 0,
      failed: [],
      message: 'Could not reach the email service.',
    }
  }

  let payload: unknown = null
  try {
    payload = (await response.json()) as unknown
  } catch {
    payload = null
  }

  if (response.status === 503 && isRecord(payload) && payload.error === 'not_configured') {
    return {
      status: 'not_configured',
      sent: 0,
      failed: [],
      message: "Email isn't set up yet.",
    }
  }
  if (!response.ok) {
    const message =
      isRecord(payload) && typeof payload.error === 'string' && payload.error
        ? payload.error
        : 'Email could not be sent right now.'
    return { status: 'failed', sent: 0, failed: [], message }
  }
  const sent =
    isRecord(payload) && typeof payload.sent === 'number' ? payload.sent : 0
  const failed: Array<{ email: string; reason: string }> =
    isRecord(payload) && Array.isArray(payload.failed)
      ? payload.failed
          .filter(
            (entry): entry is { email: string; reason: string } =>
              isRecord(entry) &&
              typeof entry.email === 'string' &&
              typeof entry.reason === 'string',
          )
          .map((entry) => ({ email: entry.email, reason: entry.reason }))
      : []
  if (sent === 0) {
    return {
      status: 'failed',
      sent: 0,
      failed,
      message:
        failed[0]?.reason ?? 'Email could not be sent right now.',
    }
  }
  return { status: 'sent', sent, failed, message: null }
}

/**
 * Send the email copy of a notification. Never throws: no session,
 * a network failure, a bad response or a provider failure all come
 * back as a result. Callers must call this AFTER the in-app
 * notification rows are saved.
 */
export async function sendNotificationEmail(
  recipients: EmailRecipient[],
  title: string,
  body: string | null,
): Promise<EmailSendResult> {
  const content = buildNotificationEmail(title, body)
  return postEmail(recipients, content.subject, content.text, content.html)
}

/**
 * Send a decision email — KYC approval / rejection / needs-info,
 * and waitlist removal. Unlike the notification copy, the subject
 * is sent exactly as given (no "Toggle Driver: " prefix — the
 * subjects already carry the brand where they need it). The body
 * is the given paragraphs plus a footer saying the email is from
 * Toggle Driver and a link to sign in. Never throws; a missing or
 * invalid recipient email comes back as 'skipped' so the caller
 * can say nothing instead of reporting a failure that never
 * happened. Callers must call this AFTER the decision is saved.
 */
export async function sendDecisionEmail(
  recipient: EmailRecipient | null,
  subject: string,
  paragraphs: string[],
): Promise<EmailSendResult> {
  if (!recipient) {
    return { status: 'skipped', sent: 0, failed: [], message: null }
  }
  const cleanParagraphs = paragraphs
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0)
  const footer = 'This email is from Toggle Driver.'
  const text = [
    ...cleanParagraphs,
    footer,
    `Sign in: ${LOGIN_URL}`,
  ].join('\n\n')
  const html = [
    '<div style="font-family: sans-serif; color: #1a1a1a;">',
    ...cleanParagraphs.map(
      (paragraph) =>
        `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`,
    ),
    `<p style="color: #555;">${escapeHtml(footer)}</p>`,
    `<p><a href="${LOGIN_URL}">Sign in to Toggle Driver</a></p>`,
    '</div>',
  ].join('')
  return postEmail([recipient], subject, text, html)
}
