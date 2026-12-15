// Identity verification (KYC) — data layer.
//
// The driver's SSN, photo ID and verification video, and the
// Super Admin review of them. The storage side is migration 0017
// (NOT applied live yet — see its header): table driver_kyc, the
// kyc-videos bucket, and the SECURITY DEFINER functions kyc_ssn(),
// masked_kyc() and kyc_queue().
//
// SECURITY — non-negotiable (see docs/BACKEND.md pattern, 0012):
// * The full SSN is NEVER readable through a plain SELECT. There
//   is no SELECT policy on driver_kyc at all — not even for the
//   owning driver. The only path to the full value is the
//   kyc_ssn() RPC, gated server-side on has_permission('kyc.approve').
// * Every other read goes through masked_kyc(), which returns the
//   status, the last 4 of the SSN, the ID photo link, the video
//   path and the submitted / reviewed fields — never the full SSN.
//   Migration 0023 added the rebuilt-KYC details to that read
//   (communications email, licence "State issued", electronic
//   signature, document signatures, NDA acceptance + when, and
//   the back-of-licence photo link), saved through the
//   save_kyc_details() RPC — see saveKycDetails() below.
// * The SSN value is NEVER written to logs, audit rows or error
//   messages. Audit rows for a review carry the decision and the
//   reason only. ssn_last4 is derived server-side by a trigger;
//   the client sends it only so the insert shape is complete.
// * The bank account is NOT re-collected here: the review screen
//   shows the bank already on file via masked_payout_account()
//   (0012) — bank name, account holder and last 4 only.
// * No automated face matching anywhere: the video is watched by
//   a human reviewer (see src/components/VideoCapture.tsx).
//
// Until migration 0017 is applied, every function here degrades
// the same way migration 0008 does in supportData.ts: reads return
// null / an empty queue, writes throw a plain-language "not set
// up yet" error. Onboarding and the admin pages must never crash
// on a missing table or function — check isKycNotAppliedError().

import { supabase } from './supabase'
import { requirePermission, signedDocumentUrl } from './adminData'
import {
  sendDecisionEmail,
  type EmailSendResult,
} from './emailNotifications'
import { isMissingTableError, sanitiseFileName } from './driverProfile'
import { clearPendingVideo, stashPendingVideo } from './pendingUploads'
import { allKycDocumentsSigned } from './kycDocuments'
import type { MaskedKycRow } from './database.types'

/** The kyc-videos bucket (migration 0017): private, video only. */
export const KYC_VIDEOS_BUCKET = 'kyc-videos'

/** MIME types the kyc-videos bucket accepts (migration 0017). */
export const ALLOWED_KYC_VIDEO_TYPES = ['video/mp4', 'video/webm'] as const

/** Max file size the kyc-videos bucket accepts: 50 MB. */
export const MAX_KYC_VIDEO_SIZE = 50 * 1024 * 1024

export type KycStatus =
  | 'not_submitted'
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'needs_info'

/** One Step 4 document signature (migration 0023): the
 *  electronic signature name and when the document was signed.
 *  A type (not an interface) so the map stays assignable to Json
 *  for the save_kyc_details() RPC args. */
export type KycDocumentSignature = {
  signature: string
  signed_at: string
}

/** A driver's KYC record as the client may see it — masked only. */
export interface KycRecord {
  driver_id: string
  status: KycStatus
  ssn_last4: string
  id_document_id: string | null
  video_path: string | null
  submitted_at: string | null
  reviewed_by: string | null
  reviewed_at: string | null
  review_note: string | null
  /**
   * Free text the admin writes for the driver (migration 0019),
   * e.g. "Please upload a clearer photo of your licence". Shown
   * on the driver home page next to the application status.
   * Null when no message was written — or when migration 0019
   * has not been applied yet (masked_kyc() then returns no such
   * field and the caller treats the missing value as null, so
   * the status card simply shows without the message).
   */
  admin_message: string | null
  /**
   * Rebuilt-KYC details (migration 0023). Each is null / empty /
   * false when migration 0023 has not been applied yet (the
   * masked_kyc() of an older migration returns no such field)
   * or when the driver has not filled it in yet — the caller
   * treats the missing value as "not provided" instead of
   * crashing, same as admin_message above.
   */
  /** Optional communications email (Step 1 Name screen). */
  comms_email: string | null
  /** Licence "State issued" (Step 1 licence screen). */
  licence_state_issued: string | null
  /** Electronic signature name (Step 1), reused on Step 4 docs. */
  electronic_signature: string | null
  /** One signature per Step 4 document, keyed by the document
   *  key in src/lib/kycDocuments.ts. */
  document_signatures: Record<string, KycDocumentSignature>
  /** Non-Disclosure agreement accepted (Step 1). */
  nda_accepted: boolean
  /** When the NDA was first accepted (stamped server-side). */
  nda_accepted_at: string | null
  /** driver_documents.id of the back-of-licence photo (Step 3). */
  licence_back_document_id: string | null
}

/** One row of the admin review queue. */
export interface KycQueueRow {
  driver_id: string
  first_name: string | null
  last_name: string | null
  email: string
  status: KycStatus
  submitted_at: string | null
  /**
   * True when every Step 4 document is signed (final SUBMIT
   * done), false when a 'pending' row is really a driver who
   * submitted Step 3 but has not finished Step 4 yet — not
   * truly awaiting review (2026-12-12). Null when unknown
   * (decided rows, or the signature read failed) — callers
   * then fall back to the plain status label.
   */
  documents_complete: boolean | null
}

/** Bank display for the review screen: masked, via 0012. */
export interface KycBankDisplay {
  bank_name: string
  account_holder_name: string
  account_last4: string
}

/** The driver's primary vehicle (Step 2), for the review screen. */
export interface KycVehicleDisplay {
  vehicle_type: string
  make: string | null
  model: string | null
  year: number | null
  colour: string | null
  licence_plate: string | null
}

/**
 * Everything the admin review screen needs for one driver: the
 * masked record, plus — only when the caller holds kyc.approve —
 * the full SSN, plus 60-second signed URLs for the ID photo and
 * the video, plus the masked bank on file.
 */
export interface KycReview extends KycRecord {
  /** Full SSN only when the caller holds kyc.approve, else null. */
  ssn: string | null
  idPhotoUrl: string | null
  /** Signed URL for the back-of-licence photo (migration 0023),
   *  same 60-second pattern as idPhotoUrl, else null. */
  licenceBackPhotoUrl: string | null
  /** Signed URL for the front-of-licence photo — the
   *  'drivers_licence' driver_documents row, same 60-second
   *  pattern as idPhotoUrl, else null. The front photo is
   *  required to submit Step 3 but, unlike the back photo, its
   *  id is not stored on driver_kyc, so it is looked up here
   *  by driver + document type (newest first). */
  licenceFrontPhotoUrl: string | null
  /** Signed URL for the proof-of-insurance file (Step 2, the
   *  'vehicle_insurance' driver_documents row), else null.
   *  A link, not an image — the file may be a PDF. */
  insuranceUrl: string | null
  /** File name of the proof-of-insurance upload, if stored. */
  insuranceFileName: string | null
  /** The driver's primary vehicle (Step 2), else null. */
  vehicle: KycVehicleDisplay | null
  videoUrl: string | null
  bank: KycBankDisplay | null
}

export const KYC_STATUS_LABEL: Record<KycStatus, string> = {
  not_submitted: 'Not submitted',
  pending: 'Pending review',
  approved: 'Approved',
  rejected: 'Rejected',
  needs_info: 'Needs more information',
}

/** Plain-language notice when migration 0017 has not been applied. */
export const KYC_NOT_APPLIED_NOTICE =
  'Identity verification is not set up yet — please check back shortly.'

/** Plain-language notice when migration 0021 has not been applied. */
export const KYC_DECIDE_NOT_APPLIED_NOTICE =
  'Identity verification decisions are not set up yet — migration 0021 has not been applied to the database.'

/**
 * True when a Supabase error means migration 0017 has not been
 * applied yet: the driver_kyc table, one of its RPCs, or the
 * kyc-videos bucket does not exist. Same detection pattern as
 * isMissingTableError() in driverProfile.ts / supportData.ts.
 */
export function isKycNotAppliedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  if (isMissingTableError(err)) return true
  const record = err as { code?: unknown; message?: unknown }
  // PostgREST PGRST202: function not found in the schema cache.
  if (record.code === 'PGRST202') return true
  const message = String(record.message ?? '')
  if (
    /could not find the function/i.test(message) &&
    /masked_kyc|kyc_ssn|kyc_queue/.test(message)
  ) {
    return true
  }
  if (/relation .* does not exist/i.test(message) && /driver_kyc/.test(message)) {
    return true
  }
  // Storage: the bucket does not exist yet.
  if (/bucket not found/i.test(message) && /kyc-videos/.test(message)) {
    return true
  }
  // The plain-language notice itself, thrown by submitKyc() /
  // uploadKycVideo() when they hit the missing setup first — so a
  // caller that catches and re-checks still recognises it.
  if (message.includes('Identity verification is not set up yet')) {
    return true
  }
  return false
}

/**
 * True when a Supabase error means migration 0021 has not been
 * applied yet: the decide_kyc() function does not exist. Same
 * detection pattern as isKycNotAppliedError() above (PostgREST
 * PGRST202: function not found in the schema cache).
 */
function isDecideKycNotAppliedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const record = err as { code?: unknown; message?: unknown }
  if (record.code === 'PGRST202') return true
  const message = String(record.message ?? '')
  return (
    /could not find the function/i.test(message) &&
    /decide_kyc/.test(message)
  )
}

/** True when the SSN has exactly 9 digits (dashes allowed). */
export function validateSsn(ssn: string): boolean {
  return /^\d{9}$/.test(ssn.replace(/\D/g, ''))
}

/** Mask an SSN last-4 for display: "•••-••-1234". */
export function maskSsn(ssnLast4: string): string {
  const last4 = ssnLast4.replace(/\D/g, '').slice(-4)
  return `•••-••-${last4}`
}

/** Format a raw SSN input as XXX-XX-XXXX while typing. */
export function formatSsnInput(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 9)
  if (digits.length <= 3) return digits
  if (digits.length <= 5) return `${digits.slice(0, 3)}-${digits.slice(3)}`
  return `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`
}

function toKycRecord(row: MaskedKycRow): KycRecord {
  return {
    driver_id: row.driver_id,
    status: row.status,
    ssn_last4: row.ssn_last4,
    id_document_id: row.id_document_id,
    video_path: row.video_path,
    submitted_at: row.submitted_at,
    reviewed_by: row.reviewed_by,
    reviewed_at: row.reviewed_at,
    review_note: row.review_note,
    // Missing when migration 0019 has not been applied yet —
    // masked_kyc() then returns no such field, and the caller
    // treats it as "no message" instead of crashing.
    admin_message: row.admin_message ?? null,
    // Missing when migration 0023 has not been applied yet —
    // same treatment: "not provided" instead of crashing.
    comms_email: row.comms_email ?? null,
    licence_state_issued: row.licence_state_issued ?? null,
    electronic_signature: row.electronic_signature ?? null,
    document_signatures: toDocumentSignatures(
      row.document_signatures,
    ),
    nda_accepted: row.nda_accepted ?? false,
    nda_accepted_at: row.nda_accepted_at ?? null,
    licence_back_document_id: row.licence_back_document_id ?? null,
  }
}

/**
 * Normalise the document_signatures jsonb value from
 * masked_kyc() into a plain map of document key -> signature.
 * Anything that is not a {"signature", "signed_at"} object is
 * dropped, so a malformed stored value can never crash a page
 * that reads it.
 */
function toDocumentSignatures(
  value: unknown,
): Record<string, KycDocumentSignature> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }
  const out: Record<string, KycDocumentSignature> = {}
  for (const [key, entry] of Object.entries(
    value as Record<string, unknown>,
  )) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue
    }
    const { signature, signed_at } = entry as {
      signature?: unknown
      signed_at?: unknown
    }
    if (typeof signature !== 'string' || typeof signed_at !== 'string') {
      continue
    }
    out[key] = { signature, signed_at }
  }
  return out
}

/**
 * True when migration 0017 has been applied (the masked_kyc()
 * function exists). Unlike loadKycStatus(), which returns null
 * both for "no row" and for "not applied", this tells the caller
 * which one it is — onboarding needs to know, so it can show the
 * plain "not set up yet" state instead of the KYC form.
 */
export async function isKycAvailable(driverId: string): Promise<boolean> {
  const { error } = await supabase
    .rpc('masked_kyc', { p_driver_id: driverId })
    .maybeSingle()
  if (error) return !isKycNotAppliedError(error)
  return true
}

/**
 * Load one driver's KYC record through the masked_kyc() RPC —
 * the owning driver or an admin with kyc.view / kyc.approve.
 * Returns null when there is no row yet, or when migration 0017
 * has not been applied (the caller shows the "not set up yet"
 * state instead of crashing).
 */
export async function loadKycStatus(
  driverId: string,
): Promise<KycRecord | null> {
  const { data, error } = await supabase
    .rpc('masked_kyc', { p_driver_id: driverId })
    .maybeSingle()
  if (error) {
    if (isKycNotAppliedError(error)) return null
    throw error
  }
  if (!data) return null
  return toKycRecord(data)
}

export interface SubmitKycInput {
  /** Full SSN, 9 digits (dashes allowed). Never logged. */
  ssn: string
  /** driver_documents.id of the uploaded ID photo. */
  idDocumentId: string
  /** Storage path of the uploaded video in kyc-videos. */
  videoPath: string
}

/**
 * Submit (or resubmit) the signed-in driver's KYC. Driver only.
 *
 * All three pieces must be present and the SSN must be 9 digits.
 * The save runs server-side through the submit_kyc() RPC
 * (migration 0020): it resolves the caller's own driver row from
 * auth.uid(), validates the SSN and the ID photo, and upserts the
 * driver_kyc row with status 'pending' and submitted_at now. A
 * resubmit after rejected / needs_info re-opens the review the
 * same way (the previous review note is kept so the driver can
 * still see what was asked for; reviewed_by / reviewed_at are
 * cleared because the old decision no longer stands). The
 * server-side trigger derives ssn_last4 from the SSN and blocks
 * a driver from setting any other status — see migration 0017.
 *
 * The RPC exists because a direct upsert from the client was
 * refused with 42501 ("new row violates row-level security
 * policy for table driver_kyc") even though the table's policies
 * are exactly as written — the policy check failed for the
 * caller. The RPC runs as the database owner and re-checks
 * ownership inside, so the submit no longer depends on the
 * table policies. Do NOT switch this back to a direct upsert
 * without re-checking that a live driver submit passes.
 *
 * The RPC must be applied live before this code is deployed;
 * until then the call fails with PGRST202 and the caller shows
 * the plain "not set up yet" state, as before.
 */
export async function submitKyc(input: SubmitKycInput): Promise<void> {
  const ssnDigits = input.ssn.replace(/\D/g, '')
  if (!validateSsn(input.ssn)) {
    throw new Error('Enter your 9-digit Social Security number.')
  }
  if (!input.idDocumentId) {
    throw new Error(
      'Upload a photo of your government-issued ID first (Documents step).',
    )
  }
  if (!input.videoPath) {
    throw new Error('Record or upload your verification video first.')
  }
  const { error } = await supabase.rpc('submit_kyc', {
    p_ssn: ssnDigits,
    p_id_document_id: input.idDocumentId,
    p_video_path: input.videoPath,
  })
  if (error) {
    if (isKycNotAppliedError(error)) {
      throw new Error(KYC_NOT_APPLIED_NOTICE)
    }
    throw error
  }
}

export interface SaveKycDetailsInput {
  /** Optional communications email (Step 1). Null keeps the
   *  stored value. */
  commsEmail: string | null
  /** Licence "State issued" (Step 1). Null keeps the stored value. */
  licenceState: string | null
  /** Electronic signature name (Step 1). Null keeps the stored value. */
  electronicSignature: string | null
  /** Full Step 4 document-signature map (every signed document),
   *  or null to leave the stored signatures untouched. The server
   *  merges, never replaces, so a partial map never wipes
   *  signatures already stored. */
  documentSignatures: Record<string, KycDocumentSignature> | null
  /** NDA acceptance (Step 1). Null keeps the stored value. */
  ndaAccepted: boolean | null
  /** driver_documents.id of the back-of-licence photo (Step 3).
   *  Null keeps the stored link. */
  licenceBackDocumentId: string | null
}

/**
 * Save the rebuilt-KYC details (migration 0023) through the
 * save_kyc_details() RPC: the Step 1 values (communications
 * email, licence "State issued", electronic signature, NDA
 * acceptance), the back-of-licence photo link, and the Step 4
 * document signatures. The RPC updates ONLY those seven columns
 * — never status or any review field — and only while the KYC row
 * is still 'pending', so it runs before any decision. A null
 * argument never wipes a value already stored.
 *
 * Called at two points: right after submitKyc() in the Step 3
 * submit (documentSignatures null there — Step 4 has not been
 * reached yet) and at the Step 4 SUBMIT (the full signature map).
 * When migration 0023 has not been applied yet the call fails
 * with PGRST202 and throws the plain "not set up yet" notice,
 * exactly like submitKyc() — the caller treats that as grace
 * (the application already submitted / the driver still
 * navigates on) and never blocks on it.
 */
export async function saveKycDetails(
  input: SaveKycDetailsInput,
): Promise<void> {
  const { error } = await supabase.rpc('save_kyc_details', {
    p_comms_email: input.commsEmail,
    p_licence_state_issued: input.licenceState,
    p_electronic_signature: input.electronicSignature,
    p_document_signatures: input.documentSignatures,
    p_nda_accepted: input.ndaAccepted,
    p_licence_back_document_id: input.licenceBackDocumentId,
  })
  if (error) {
    if (isKycNotAppliedError(error)) {
      throw new Error(KYC_NOT_APPLIED_NOTICE)
    }
    throw error
  }
}

/**
 * The in-progress KYC form draft (migration 0028), mirrored to
 * driver_profiles.kyc_draft as the driver goes. This is the same
 * pre-submit state the form remembers in the browser's local
 * storage — kept server-side too, so closing the tab never loses
 * it on phones whose browser clears local storage (budget
 * Android phones, clear-on-exit browsers). Local storage stays
 * the instant on-device copy; this is the durable backstop the
 * form falls back to on load when local storage has nothing.
 *
 * Contains the SSN value and the bank account / routing numbers
 * like every other field (Ann, 2026-12-11: memory-only storage
 * kept losing them on page reloads and causing problems). The
 * draft is cleared at the Step 4 SUBMIT. `form` is the partial
 * form fields (all strings); `screens`
 * is the sub-screen the driver was on in each step, keyed by
 * step id ("1".."4"). A type (not an interface) so it stays
 * assignable to Json for the driver_profiles update.
 */
export type KycDraft = {
  form: Record<string, string> | null
  commsEmail: string
  licenceState: string
  signature: string
  docSigned: Record<string, boolean>
  docSignedAt: Record<string, string>
  ndaAccepted: boolean
  licenceConfirm: string
  ssnEntered: boolean
  /** The SSN as typed, stored like every other field so a page
   *  reload never loses it before the Step 3 submit. */
  ssn: string
  screens: Record<string, string>
  videoPath: string | null
  /** Which step was open ('hub' or '1'..'4'), so a page reload
   *  mid-step — a low-memory phone killing the page while the
   *  photo picker is open — reopens the same step instead of
   *  dumping the driver back on the steps page. */
  view: string
}

/**
 * Load the driver's saved form draft, or null when there is
 * none. Best-effort by design: any failure — including the
 * kyc_draft column not existing yet (migration 0028 not
 * applied) — returns null and the form falls back to local
 * storage exactly as before. Never throws, never blocks the
 * form.
 */
export async function loadKycDraft(
  userId: string,
): Promise<KycDraft | null> {
  try {
    const { data, error } = await supabase
      .from('driver_profiles')
      .select('kyc_draft')
      .eq('user_id', userId)
      .maybeSingle()
    if (error || !data) return null
    const draft = data.kyc_draft
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
      return null
    }
    return draft as unknown as KycDraft
  } catch {
    return null
  }
}

/**
 * Mirror the in-progress form draft to the database (or clear
 * it with null at the Step 4 SUBMIT). Best-effort: any failure
 * — including the column not existing yet — is swallowed,
 * because local storage still holds the same state and the form
 * must never block on this backstop. Never throws.
 */
export async function saveKycDraft(
  driverId: string,
  draft: KycDraft | null,
): Promise<void> {
  try {
    await supabase
      .from('driver_profiles')
      .update({ kyc_draft: draft })
      .eq('id', driverId)
  } catch {
    // Best-effort backstop — local storage still has the state.
  }
}

/**
 * Upload a verification video to the kyc-videos bucket.
 * Path convention (enforced by the storage policy): the first
 * folder must be the uploading user's Auth id:
 *   <auth-user-uuid>/kyc-<timestamp>-<file-name>
 * MIME and size are validated client-side first, matching the
 * bucket limits in migration 0017. Returns the storage path.
 */
export async function uploadKycVideo(
  file: Blob,
  fileName: string,
): Promise<string> {
  if (
    !ALLOWED_KYC_VIDEO_TYPES.includes(
      file.type as (typeof ALLOWED_KYC_VIDEO_TYPES)[number],
    )
  ) {
    throw new Error(
      'That video format is not accepted. Upload an MP4 or WebM video.',
    )
  }
  if (file.size > MAX_KYC_VIDEO_SIZE) {
    throw new Error(
      'That video is larger than 50 MB. Record a shorter video or upload a smaller file.',
    )
  }
  const { data: user, error: userError } = await supabase.auth.getUser()
  if (userError) throw userError
  if (!user.user) throw new Error('You need to sign in again.')
  // Stash the video on the device before uploading it: on a
  // phone, returning from the camera/photo picker commonly
  // reloads the page, which aborts an upload in flight. The
  // stash is local and fast, so it lands before any reload —
  // and if the upload is still cut off, the KYC shell resumes
  // it from the stash on the next load.
  const stashed = await stashPendingVideo(user.user.id, file, fileName, true)
  const storagePath = `${user.user.id}/kyc-${Date.now()}-${sanitiseFileName(fileName)}`
  const { error } = await supabase.storage
    .from(KYC_VIDEOS_BUCKET)
    .upload(storagePath, file, { upsert: true, contentType: file.type })
  if (error) {
    if (isKycNotAppliedError(error)) {
      throw new Error(KYC_NOT_APPLIED_NOTICE)
    }
    throw error
  }
  if (stashed) void clearPendingVideo(user.user.id)
  return storagePath
}

/**
 * The admin review queue, through the kyc_queue() RPC. Callers
 * need kyc.view or kyc.approve — the function refuses anyone else
 * server-side. Pending and needs_info come first, then rejected,
 * then approved. Returns an empty list when migration 0017 has
 * not been applied yet.
 */
export async function loadKycQueue(): Promise<KycQueueRow[]> {
  const { data, error } = await supabase.rpc('kyc_queue')
  if (error) {
    if (isKycNotAppliedError(error)) return []
    throw error
  }
  const rows: KycQueueRow[] = (data ?? []).map((row) => ({
    driver_id: row.driver_id,
    first_name: row.first_name,
    last_name: row.last_name,
    email: row.email,
    status: row.status,
    submitted_at: row.submitted_at,
    documents_complete: null,
  }))
  // kyc_queue() does not return document_signatures, and a
  // 'pending' row only means Step 3 was submitted — Step 4 may
  // still be unfinished, in which case the driver is not
  // awaiting review at all. Read each pending row's masked
  // record to tell the two apart (queue is small; a failed
  // read leaves documents_complete null and the plain
  // 'Pending review' label stands).
  await Promise.all(
    rows
      .filter((row) => row.status === 'pending')
      .map(async (row) => {
        try {
          const record = await loadKycStatus(row.driver_id)
          if (record) {
            row.documents_complete = allKycDocumentsSigned(
              record.document_signatures,
            )
          }
        } catch {
          // Leave null — never fail the whole queue for this.
        }
      }),
  )
  return rows
}

/** True when the signed-in user holds the named permission. */
async function holdsPermission(perm: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('has_permission', { perm })
  if (error) throw error
  return Boolean(data)
}

/**
 * Load everything the admin review screen needs for one driver.
 *
 * The full SSN is fetched only when the caller holds kyc.approve
 * (checked via the has_permission() rpc, same pattern as
 * adminData.ts requirePermission — the RPC argument is `perm`,
 * per 0002_rls.sql). Anyone else gets ssn: null. The ID photo,
 * both licence photos and the video come back as 60-second signed
 * URLs; the proof of insurance as a signed link (it may be a
 * PDF); the primary vehicle as plain fields; the bank on file
 * comes from the masked_payout_account() RPC (0012) — bank name,
 * account holder and last 4 only, or null when no bank is on file
 * or that migration is missing.
 */
export async function loadKycForDriver(driverId: string): Promise<KycReview> {
  const record = await loadKycStatus(driverId)
  if (!record) {
    throw new Error('No identity verification has been submitted for this driver.')
  }

  const canApprove = await holdsPermission('kyc.approve')
  let ssn: string | null = null
  if (canApprove) {
    const { data, error } = await supabase.rpc('kyc_ssn', {
      p_driver_id: driverId,
    })
    if (error) {
      if (isKycNotAppliedError(error)) {
        throw new Error(KYC_NOT_APPLIED_NOTICE)
      }
      throw error
    }
    ssn = data ?? null
  }

  let idPhotoUrl: string | null = null
  if (record.id_document_id) {
    const { data: doc, error: docError } = await supabase
      .from('driver_documents')
      .select('storage_bucket, storage_path')
      .eq('id', record.id_document_id)
      .maybeSingle()
    if (docError) throw docError
    if (doc) {
      idPhotoUrl = await signedDocumentUrl(doc.storage_bucket, doc.storage_path)
    }
  }

  // Back of the licence (migration 0023) — same pattern as the
  // ID photo above: the driver_documents row linked from
  // licence_back_document_id, as a 60-second signed URL.
  let licenceBackPhotoUrl: string | null = null
  if (record.licence_back_document_id) {
    const { data: doc, error: docError } = await supabase
      .from('driver_documents')
      .select('storage_bucket, storage_path')
      .eq('id', record.licence_back_document_id)
      .maybeSingle()
    if (docError) throw docError
    if (doc) {
      licenceBackPhotoUrl = await signedDocumentUrl(
        doc.storage_bucket,
        doc.storage_path,
      )
    }
  }

  // Front of the licence — the 'drivers_licence'
  // driver_documents row. Unlike the back photo, its id is NOT
  // stored on driver_kyc, so it is looked up by driver +
  // document type, newest first. Same 60-second signed URL
  // pattern as the ID photo. Admins may read driver_documents
  // (driver_documents_select_own_or_admin, 0002_rls.sql).
  let licenceFrontPhotoUrl: string | null = null
  {
    const { data: doc, error: docError } = await supabase
      .from('driver_documents')
      .select('storage_bucket, storage_path')
      .eq('driver_id', driverId)
      .eq('document_type', 'drivers_licence')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (docError) throw docError
    if (doc) {
      licenceFrontPhotoUrl = await signedDocumentUrl(
        doc.storage_bucket,
        doc.storage_path,
      )
    }
  }

  // Proof of auto insurance (Step 2) — the
  // 'vehicle_insurance' driver_documents row, newest first.
  // A link, not an image: the file may be a PDF.
  let insuranceUrl: string | null = null
  let insuranceFileName: string | null = null
  {
    const { data: doc, error: docError } = await supabase
      .from('driver_documents')
      .select('storage_bucket, storage_path, file_name')
      .eq('driver_id', driverId)
      .eq('document_type', 'vehicle_insurance')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (docError) throw docError
    if (doc) {
      insuranceUrl = await signedDocumentUrl(
        doc.storage_bucket,
        doc.storage_path,
      )
      insuranceFileName = doc.file_name
    }
  }

  // Primary vehicle (Step 2) — admins may read
  // driver_vehicles (driver_vehicles_select_admin, 0002_rls.sql).
  let vehicle: KycVehicleDisplay | null = null
  {
    const { data, error: vehicleError } = await supabase
      .from('driver_vehicles')
      .select('vehicle_type, make, model, year, colour, licence_plate')
      .eq('driver_id', driverId)
      .eq('is_primary', true)
      .maybeSingle()
    if (vehicleError) throw vehicleError
    if (data) {
      vehicle = {
        vehicle_type: data.vehicle_type,
        make: data.make,
        model: data.model,
        year: data.year,
        colour: data.colour,
        licence_plate: data.licence_plate,
      }
    }
  }

  const videoUrl = record.video_path
    ? await kycVideoViewUrl(record.video_path)
    : null

  let bank: KycBankDisplay | null = null
  try {
    const { data, error } = await supabase
      .rpc('masked_payout_account', { p_driver_id: driverId })
      .maybeSingle()
    if (error) throw error
    if (data) {
      bank = {
        bank_name: data.bank_name,
        account_holder_name: data.account_holder_name,
        account_last4: data.account_last4,
      }
    }
  } catch (err) {
    // No bank on file yet, or migration 0012 missing: the review
    // screen shows "no bank on file" rather than failing.
    if (isMissingTableError(err)) {
      bank = null
    } else if (
      err &&
      typeof err === 'object' &&
      'code' in err &&
      (err as { code?: unknown }).code === 'PGRST202'
    ) {
      bank = null
    } else {
      throw err
    }
  }

  return {
    ...record,
    ssn,
    idPhotoUrl,
    licenceBackPhotoUrl,
    licenceFrontPhotoUrl,
    insuranceUrl,
    insuranceFileName,
    vehicle,
    videoUrl,
    bank,
  }
}

export type KycDecision = 'approved' | 'rejected' | 'needs_info'

/**
 * Decide a driver's KYC. Requires kyc.approve, checked FIRST
 * (same requirePermission pattern as reviewDriver in adminData.ts).
 *
 * The whole decision runs server-side in one call to decide_kyc()
 * (migration 0021, SECURITY DEFINER): it updates the KYC row,
 * writes the audit row, and — when approving — puts the driver
 * profile on the waitlist ('waitlisted', migration 0022) in the
 * same transaction. A Super Admin then approves the driver from
 * the waitlist (approve_from_waitlist in adminData.ts), which is
 * what opens the portal. That replaced the old two-step client
 * flow, whose direct driver_kyc update silently changed zero rows
 * (reproduced live 2026-12-07: the queue kept showing "Pending
 * review" after every approval, and the follow-on profile update
 * then failed migration 0018's gate).
 * Approving requires drivers.approve as well, checked up front,
 * so nothing is half-done when the caller cannot finish the job.
 *
 * A reason is required for rejected and needs_info — it is shown
 * to the driver as the review note. The audit rows carry the
 * decision and the reason only — NEVER the SSN value. If
 * migration 0021 has not been applied yet, the call fails with a
 * plain-language notice instead of a database error.
 */
export async function reviewKyc(
  driverId: string,
  decision: KycDecision,
  reason: string,
): Promise<void> {
  const trimmedReason = reason.trim()
  if ((decision === 'rejected' || decision === 'needs_info') && !trimmedReason) {
    throw new Error(
      decision === 'rejected'
        ? 'A reason is required to reject an identity verification.'
        : 'A reason is required to ask for more information.',
    )
  }
  await requirePermission('kyc.approve')
  // Approving the KYC puts the driver on the waitlist, so the
  // second permission is checked up front as well — nothing is
  // half-done when the caller cannot finish the job.
  if (decision === 'approved') {
    await requirePermission('drivers.approve')
  }
  const current = await loadKycStatus(driverId)
  if (!current) {
    throw new Error('No identity verification has been submitted for this driver.')
  }
  if (current.status === decision && decision !== 'approved') {
    throw new Error(
      `This identity verification is already ${KYC_STATUS_LABEL[decision].toLowerCase()}.`,
    )
  }
  // When the KYC is already approved, the server still runs the
  // call so it can heal the driver record — an earlier approval
  // may have been interrupted after the KYC decision but before
  // the driver was waitlisted (that is exactly what happened to
  // jewel gobrum: the audit log said "approved" while the profile
  // was still pending).
  const { error } = await supabase.rpc('decide_kyc', {
    p_driver_id: driverId,
    p_decision: decision,
    p_reason: trimmedReason || null,
  })
  if (error) {
    if (isDecideKycNotAppliedError(error)) {
      throw new Error(KYC_DECIDE_NOT_APPLIED_NOTICE)
    }
    throw error
  }
}

export interface KycDecisionEmailInput {
  /** The driver's email, from profiles.email — never guessed. */
  email: string | null
  /** First name for the greeting, or the email when unknown. */
  name: string
  decision: KycDecision
  /** The review reason (review_note), shown for rejected / needs_info. */
  reason: string
  /**
   * The admin's custom message as typed on the review page (the
   * adminMessage textarea state) — passed in, never re-read from
   * the database, because the review page holds the typed text.
   * The save itself goes through the set_kyc_admin_message()
   * RPC (migration 0024), which verifies the write server-side.
   */
  adminMessage: string
}

/**
 * Email the driver their KYC decision — the email the review page
 * promises ("We'll send you an email when we're done reviewing
 * your submission"). Best-effort and never throws: call it AFTER
 * reviewKyc() succeeds, so a failed email never rolls back or
 * blocks the decision, and the caller reports the outcome
 * (emailResultNote) next to its own success message. A missing or
 * invalid email comes back as 'skipped' so the caller says
 * nothing instead of reporting a failure that never happened.
 *
 * - Approved: the driver is now on the waitlist — the email says
 *   so and promises a notification when a spot opens.
 * - Rejected / needs_info: the email carries the review reason
 *   and, when the admin wrote one, their message to the driver.
 */
export async function sendKycDecisionEmail(
  input: KycDecisionEmailInput,
): Promise<EmailSendResult> {
  const greeting = `Hi ${input.name},`
  const reason = input.reason.trim()
  const adminMessage = input.adminMessage.trim()
  if (input.decision === 'approved') {
    return sendDecisionEmail(
      input.email ? { email: input.email, name: input.name } : null,
      "Your Toggle Driver application was approved — you're on the waitlist",
      [
        greeting,
        'Good news — your identity verification was approved. Thank you for completing your application.',
        "You're now on the Toggle Driver waitlist. We'll notify you as soon as a spot opens, and then you'll be able to use the Driver Portal.",
        'You can sign in to check your status at any time.',
      ],
    )
  }
  if (input.decision === 'rejected') {
    return sendDecisionEmail(
      input.email ? { email: input.email, name: input.name } : null,
      'Update on your Toggle Driver application',
      [
        greeting,
        'Your Toggle Driver application was not approved.',
        ...(reason ? [`The reason given was: ${reason}`] : []),
        ...(adminMessage
          ? [`A message from Toggle Driver: ${adminMessage}`]
          : []),
        'You can sign in to view your application status.',
      ],
    )
  }
  return sendDecisionEmail(
    input.email ? { email: input.email, name: input.name } : null,
    'We need more information for your Toggle Driver application',
    [
      greeting,
      'We need a little more information before we can finish reviewing your Toggle Driver application.',
      ...(reason ? [`What we need: ${reason}`] : []),
      ...(adminMessage
        ? [`A message from Toggle Driver: ${adminMessage}`]
        : []),
      'Please sign in and update your application.',
    ],
  )
}

/** Plain-language notice when migration 0019 has not been applied. */
export const KYC_MESSAGE_NOT_APPLIED_NOTICE =
  'The driver message feature is not set up yet — migration 0019 has not been applied to the database.'

/** Plain-language notice when migration 0024 has not been applied. */
export const KYC_ADMIN_MESSAGE_RPC_NOT_APPLIED_NOTICE =
  'The driver message feature is not set up yet — migration 0024 has not been applied to the database.'

/**
 * True when a Supabase error means migration 0024 has not been
 * applied yet: the set_kyc_admin_message() function does not
 * exist. Same detection pattern as isDecideKycNotAppliedError()
 * (PostgREST PGRST202: function not found in the schema cache).
 */
function isSetKycAdminMessageNotAppliedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const record = err as { code?: unknown; message?: unknown }
  if (record.code === 'PGRST202') return true
  const message = String(record.message ?? '')
  return (
    /could not find the function/i.test(message) &&
    /set_kyc_admin_message/.test(message)
  )
}

/**
 * Write (or clear) the admin's free-text message for a driver.
 * Requires kyc.approve, checked FIRST. The message is separate
 * from the review decision reason (review_note): it can be written
 * or updated at any time, without changing the KYC status, and the
 * driver sees it on their home page next to their application
 * status. An empty message clears the stored one.
 *
 * The whole write runs server-side in one call to
 * set_kyc_admin_message() (migration 0024, SECURITY DEFINER):
 * it checks kyc.approve inside, updates admin_message, raises
 * when no row was written, and writes one 'kyc.message' audit
 * row with the old and new message — atomically. That replaced
 * the old direct driver_kyc UPDATE, which silently changed zero
 * rows with no error and still reported "Message saved". The
 * function returns the stored message, and the caller verifies
 * it matches what was sent, so a silent failure can never again
 * report success.
 *
 * When migration 0024 has not been applied yet, the call fails
 * with a plain-language "not set up yet" notice instead of a
 * database error. When migration 0019 has not been applied yet,
 * the update fails with "column admin_message does not exist" —
 * that is caught here and reported the same way. Nothing else in
 * the KYC flow touches the column, so the form, the queue and the
 * decisions all work with or without 0019 / 0024.
 */
export async function setKycAdminMessage(
  driverId: string,
  message: string,
): Promise<void> {
  const trimmed = message.trim().slice(0, 500)
  await requirePermission('kyc.approve')
  const current = await loadKycStatus(driverId)
  if (!current) {
    throw new Error('No identity verification has been submitted for this driver.')
  }
  const { data, error } = await supabase.rpc('set_kyc_admin_message', {
    p_driver_id: driverId,
    p_message: trimmed || null,
  })
  if (error) {
    if (isSetKycAdminMessageNotAppliedError(error)) {
      throw new Error(KYC_ADMIN_MESSAGE_RPC_NOT_APPLIED_NOTICE)
    }
    if (
      /admin_message/i.test(String(error.message ?? '')) &&
      /does not exist/i.test(String(error.message ?? ''))
    ) {
      throw new Error(KYC_MESSAGE_NOT_APPLIED_NOTICE)
    }
    if (isKycNotAppliedError(error)) {
      throw new Error(KYC_NOT_APPLIED_NOTICE)
    }
    throw error
  }
  // The RPC raises when no row was written and returns the stored
  // message — verify the round-trip here too, so a silent
  // zero-row write can never again report "Message saved".
  if (data?.admin_message !== (trimmed || null)) {
    throw new Error('The message was not saved. Try again.')
  }
}

/** Short-lived signed URL (60 seconds) to view a KYC video. */
export async function kycVideoViewUrl(path: string): Promise<string | null> {
  return signedDocumentUrl(KYC_VIDEOS_BUCKET, path)
}
