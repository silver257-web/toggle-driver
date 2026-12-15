// Driver profile helpers — Stage 3 (authentication + onboarding).
//
// Profile creation is done client-side, not by a database trigger:
// after sign-in, ensureDriverProfile() upserts the driver's `profiles`
// row (id = auth user id) and their `driver_profiles` row (user_id =
// auth user id). Upserts are idempotent, so re-running is safe.
//
// RLS shapes what this module may do — it never touches approval
// fields (status, approved_at/by, rejection/suspension fields) or
// document review fields: the triggers in 0004_functions.sql block
// non-admins from changing those, and drivers must never attempt it.
// It also never touches delivery_assignments, earnings or payouts:
// there is no driver write policy on those tables at all.

import type { User } from '@supabase/supabase-js'
import { allKycDocumentsSigned } from './kycDocuments'
import { supabase } from './supabase'
import type {
  DocumentType,
  DriverDocumentRow,
  DriverPayoutAccountRow,
  DriverProfileRow,
  DriverStatus,
  DriverVehicleRow,
  ProfileRow,
} from './database.types'

export const DRIVER_DOCUMENTS_BUCKET = 'driver-documents'

/** Bucket for admin-uploaded driver profile pictures (migration
 *  0025). Private; admins upload, the owning driver (or an admin)
 *  reads. */
export const DRIVER_PROFILE_PICTURES_BUCKET = 'driver-profile-pictures'

/** MIME types the profile-pictures bucket accepts (migration 0025). */
export const ALLOWED_PROFILE_PICTURE_TYPES = [
  'image/jpeg',
  'image/png',
] as const

/** Max file size the profile-pictures bucket accepts: 10 MB. */
export const MAX_PROFILE_PICTURE_SIZE = 10 * 1024 * 1024

/** MIME types the driver-documents bucket accepts (migration 0003). */
export const ALLOWED_DOCUMENT_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
] as const

/** Max file size the driver-documents bucket accepts: 10 MB. */
export const MAX_DOCUMENT_SIZE = 10 * 1024 * 1024

/** Vehicle types offered at sign-up and in onboarding (brief). */
export const VEHICLE_TYPES = [
  'Sedan',
  'SUV / Crossover',
  'Hatchback',
  'Pickup truck',
  'Van',
] as const

/** The KYC statuses, mirroring src/lib/kycData.ts KycStatus.
 *  Kept as a local union so this module does not statically import
 *  kycData (kycData imports this module — a static import would be
 *  a cycle; loadApplicationSummary loads kycData dynamically). */
export type KycStatusValue =
  | 'not_submitted'
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'needs_info'

export interface DriverRows {
  profile: ProfileRow | null
  driverProfile: DriverProfileRow | null
  documents: DriverDocumentRow[]
  primaryVehicle: DriverVehicleRow | null
  /**
   * Whether the driver has submitted identity verification (KYC):
   * true when a KYC row exists with any status other than
   * 'not_submitted', false when no row exists, null when it was
   * not loaded (loadDriverRows leaves it null; loadApplicationSummary
   * fills it in). Null never blocks the application — when
   * migration 0017 has not been applied yet, the KYC item is
   * simply not counted as missing (graceful degradation, same
   * philosophy as the payment step before migration 0007).
   */
  kycSubmitted: boolean | null
  /**
   * The driver's KYC status, or null when it was not loaded
   * (loadDriverRows leaves it null; loadApplicationSummary fills
   * it in — null also when migration 0017 has not been applied
   * yet). The access gate (driverAccess) reads this, so a
   * rejected / needs-info review sends the driver back to the
   * KYC form to resubmit.
   */
  kycStatus: KycStatusValue | null
  /**
   * True when migration 0017 has been applied (masked_kyc()
   * exists). False when it has not — the gate then falls back to
   * the plain application items, so a missing migration never
   * locks a driver out of the portal.
   */
  kycAvailable: boolean
  /** Admin's custom message / review note from the KYC record,
   *  filled by loadApplicationSummary so the Home status card
   *  renders complete on first paint (no message pop-in). */
  kycAdminMessage: string | null
  kycReviewNote: string | null
  /**
   * True when every Step 4 document is signed (final SUBMIT
   * done), false when the KYC row was loaded and signatures are
   * incomplete / no row exists, null when not loaded (migration
   * 0017 missing — graceful degradation, never blocks). The
   * Step 3 submit sets KYC 'pending' before Step 4, so this —
   * not the pending status — is what marks an application as
   * truly submitted (2026-12-12 premature under-review fix).
   */
  kycDocumentsComplete: boolean | null
}

/** Display info for the portal sidebar/topbar, from live rows. */
export interface DriverDisplay {
  firstName: string
  lastName: string
  email: string
  phone: string
  city: string
  zone: string
  vehicle: string
  /** Storage path of the profile picture in the
   *  driver-profile-pictures bucket (migration 0025), or null when
   *  the driver has no picture — the portal then shows the first
   *  initial instead. */
  profilePicturePath: string | null
}

function metadataString(user: User, key: string): string {
  const value = user.user_metadata?.[key]
  return typeof value === 'string' ? value : ''
}

/**
 * Make sure the signed-in driver's rows exist. Called from the
 * auth-state handler on sign-in (and when a confirmed sign-up lands
 * the user in a session). Upsert by id / user_id so it is safe to
 * call on every sign-in.
 *
 * First name, last name and phone are copied from the sign-up
 * user_metadata — the Register page writes exactly these keys
 * (first_name, last_name, phone; see src/pages/Register.tsx) — but
 * ONLY when the metadata actually has a value. An upsert that wrote
 * null over a stored name/phone would wipe what the driver already
 * entered on every sign-in: the Stage 12 test driver was created
 * via SQL with no metadata, and every sign-in blanked the name and
 * phone back to empty (item 34). When metadata has no value, the
 * stored value is kept.
 */
export async function ensureDriverProfile(user: User): Promise<{
  profile: ProfileRow
  driverProfile: DriverProfileRow
}> {
  const firstName = metadataString(user, 'first_name')
  const lastName = metadataString(user, 'last_name')
  const phone = metadataString(user, 'phone')

  const { data: existing } = await supabase
    .from('profiles')
    .select('first_name,last_name,phone')
    .eq('id', user.id)
    .maybeSingle()

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .upsert(
      {
        id: user.id,
        email: user.email ?? '',
        first_name: firstName || existing?.first_name || null,
        last_name: lastName || existing?.last_name || null,
        phone: phone || existing?.phone || null,
      },
      { onConflict: 'id' },
    )
    .select()
    .single()
  if (profileError) throw profileError

  const { data: driverProfile, error: driverError } = await supabase
    .from('driver_profiles')
    .upsert({ user_id: user.id }, { onConflict: 'user_id' })
    .select()
    .single()
  if (driverError) throw driverError

  return { profile, driverProfile }
}

/** Load the driver's rows (profile, driver profile, documents, vehicle). */
export async function loadDriverRows(userId: string): Promise<DriverRows> {
  const [{ data: profile }, { data: driverProfile }] = await Promise.all([
    supabase.from('profiles').select('*').eq('id', userId).maybeSingle(),
    supabase
      .from('driver_profiles')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle(),
  ])

  const driverId = driverProfile?.id ?? null
  let documents: DriverDocumentRow[] = []
  let primaryVehicle: DriverVehicleRow | null = null
  if (driverId) {
    const [{ data: docs }, { data: vehicles }] = await Promise.all([
      supabase
        .from('driver_documents')
        .select('*')
        .eq('driver_id', driverId)
        .order('created_at', { ascending: true }),
      supabase
        .from('driver_vehicles')
        .select('*')
        .eq('driver_id', driverId)
        .order('is_primary', { ascending: false })
        .order('created_at', { ascending: true }),
    ])
    documents = docs ?? []
    primaryVehicle =
      vehicles?.find((v) => v.is_primary) ?? vehicles?.[0] ?? null
  }

  return {
    profile,
    driverProfile,
    documents,
    primaryVehicle,
    kycSubmitted: null,
    kycAdminMessage: null,
    kycReviewNote: null,
    kycStatus: null,
    kycAvailable: false,
    kycDocumentsComplete: null,
  }
}

/** Load display info for the portal chrome from the live rows. */
export async function loadDriverDisplay(user: User): Promise<DriverDisplay> {
  const rows = await loadDriverRows(user.id)
  const firstName =
    rows.profile?.first_name ?? metadataString(user, 'first_name')
  const lastName =
    rows.profile?.last_name ?? metadataString(user, 'last_name')
  return {
    firstName,
    lastName,
    email: rows.profile?.email ?? user.email ?? '',
    phone: rows.profile?.phone ?? metadataString(user, 'phone'),
    city:
      rows.driverProfile?.city ?? metadataString(user, 'city'),
    zone: metadataString(user, 'zone') || 'Riverside',
    vehicle:
      rows.primaryVehicle?.vehicle_type ??
      metadataString(user, 'vehicle_type') ??
      'Sedan',
    profilePicturePath:
      rows.driverProfile?.profile_picture_path ?? null,
  }
}

/** Short-lived signed URL (60 seconds) for a driver's profile
 *  picture, or null when there is no picture / the URL cannot be
 *  made. The portal avatar shows the picture when this returns a
 *  URL and the first initial otherwise. */
export async function driverProfilePictureUrl(
  path: string | null,
): Promise<string | null> {
  if (!path) return null
  const { data, error } = await supabase.storage
    .from(DRIVER_PROFILE_PICTURES_BUCKET)
    .createSignedUrl(path, 60)
  if (error) return null
  return data.signedUrl
}

// ------------------------------------------------------- application status --

export interface MissingItem {
  key: string
  label: string
}

export interface ApplicationSummary {
  /** Raw driver_profiles.status ('pending' when no row exists yet). */
  status: DriverStatus
  /** Display label, per the mapping in docs/BACKEND.md. */
  label: string
  /** Plain-language line explaining what the status means and next steps. */
  explanation: string
  /** True when the status is 'pending' and every required item is present. */
  submitted: boolean
  /** True when the application still needs items. */
  incomplete: boolean
  /** Items still missing (only meaningful when incomplete). */
  missing: MissingItem[]
  rejectionReason: string | null
  suspensionReason: string | null
  rows: DriverRows
  /**
   * The driver's KYC status, or null when migration 0017 has not
   * been applied yet (or the row was not loaded). The portal
   * access gate (driverAccess) and the home status banner read
   * this — it is what turns "under review" into "waitlisted" once
   * an admin approves the KYC, and into "accepted" once a Super
   * Admin approves the driver from the waitlist.
   */
  kycStatus: KycStatusValue | null
  /** True when migration 0017 has been applied. */
  kycAvailable: boolean
  /** Admin's custom message / review note, for the Home status
   *  card — carried in the summary so the card never renders
   *  first without the message and then pops it in. */
  kycAdminMessage: string | null
  kycReviewNote: string | null
  /** See DriverRows.kycDocumentsComplete. */
  kycDocumentsComplete: boolean | null
}

const REQUIRED_ITEMS: Array<{
  key: string
  label: string
  present: (rows: DriverRows) => boolean
}> = [
  {
    key: 'first_name',
    label: 'First name',
    present: (r) => Boolean(r.profile?.first_name?.trim()),
  },
  {
    key: 'last_name',
    label: 'Last name',
    present: (r) => Boolean(r.profile?.last_name?.trim()),
  },
  {
    key: 'phone',
    label: 'Mobile phone',
    present: (r) => Boolean(r.profile?.phone?.trim()),
  },
  {
    key: 'date_of_birth',
    label: 'Date of birth',
    present: (r) => Boolean(r.driverProfile?.date_of_birth),
  },
  {
    key: 'address_line1',
    label: 'Address line 1',
    present: (r) => Boolean(r.driverProfile?.address_line1?.trim()),
  },
  {
    key: 'city',
    label: 'City',
    present: (r) => Boolean(r.driverProfile?.city?.trim()),
  },
  {
    key: 'state',
    label: 'State',
    present: (r) => Boolean(r.driverProfile?.state?.trim()),
  },
  {
    key: 'postal_code',
    label: 'Postal code',
    present: (r) => Boolean(r.driverProfile?.postal_code?.trim()),
  },
  {
    key: 'licence_number',
    label: 'Driving licence number',
    present: (r) => Boolean(r.driverProfile?.licence_number?.trim()),
  },
  {
    key: 'licence_expiry',
    label: 'Driving licence expiry date',
    present: (r) => Boolean(r.driverProfile?.licence_expiry),
  },
  {
    key: 'drivers_licence',
    label: 'Driving licence document',
    present: (r) =>
      r.documents.some((d) => d.document_type === 'drivers_licence'),
  },
  {
    key: 'vehicle',
    label: 'Vehicle details',
    present: (r) => Boolean(r.primaryVehicle),
  },
  {
    key: 'kyc',
    label: 'Identity verification',
    // "Submitted", not "approved": approval is the admin gate, not
    // the driver's submission state. present is true when KYC was
    // submitted (any status other than not_submitted) — or when it
    // was not loaded at all (kycSubmitted null, e.g. migration
    // 0017 not applied yet), so the item never blocks the
    // application on a missing migration; it only blocks when we
    // KNOW nothing has been submitted.
    present: (r) => r.kycSubmitted !== false,
  },
]

/**
 * Application-status mapping (documented in docs/BACKEND.md):
 * pending / under_review with Step 4 documents NOT all signed
 * (known incomplete — including no KYC row at all, e.g. a
 * profile left 'under_review' before identity verification was
 * ever submitted) → "Incomplete"; under_review with every
 * document signed → "Under Review"; waitlisted → "Waitlist";
 * approved → "Approved"; rejected → "Rejected";
 * suspended → "Suspended"; pending + every required item present
 * + documents signed → "Submitted"; otherwise → "Incomplete".
 * Status is never changed from the client — only an admin can
 * move it (Stage 5+).
 */
export function computeApplicationStatus(rows: DriverRows): ApplicationSummary {
  const status: DriverStatus = rows.driverProfile?.status ?? 'pending'
  const missing = REQUIRED_ITEMS.filter((item) => !item.present(rows)).map(
    ({ key, label }) => ({ key, label }),
  )
  const allPresent = missing.length === 0
  const rejectionReason = rows.driverProfile?.rejection_reason ?? null
  const suspensionReason = rows.driverProfile?.suspension_reason ?? null

  // KYC not finished: the final SUBMIT (every Step 4 document
  // signed) has not happened — whether the driver never
  // submitted identity verification at all (no driver_kyc row,
  // kycStatus 'not_submitted') or submitted Step 3 only (KYC
  // 'pending', Step 4 unsigned). Either way this reads
  // Incomplete (gate: needsKyc, resume the form), never
  // Submitted/under review — otherwise a profile status of
  // 'under_review' locks the driver out of the KYC form
  // forever (Robin Leland, 2026-12-12). Null (migration 0017
  // not applied / not loaded) never blocks: graceful fallback.
  if (
    (status === 'pending' || status === 'under_review') &&
    rows.kycDocumentsComplete === false
  ) {
    return {
      status,
      label: 'Incomplete',
      explanation:
        'Your application is not finished yet. Complete the missing items below, then submit it for review.',
      submitted: false,
      incomplete: true,
      missing: [...missing, { key: 'documents', label: 'Documents (Step 4)' }],
      rejectionReason,
      suspensionReason,
      rows,
      kycStatus: rows.kycStatus ?? null,
      kycAvailable: rows.kycAvailable ?? false,
      kycAdminMessage: rows.kycAdminMessage ?? null,
      kycReviewNote: rows.kycReviewNote ?? null,
      kycDocumentsComplete: false,
    }
  }

  switch (status) {
    case 'under_review':
      return {
        status,
        label: 'Under Review',
        explanation:
          'We are reviewing your application now. We will check your details and documents and let you know once a decision is made.',
        submitted: false,
        incomplete: false,
        missing: [],
        rejectionReason,
        suspensionReason,
        rows,
        kycStatus: rows.kycStatus ?? null,
        kycAvailable: rows.kycAvailable ?? false,
        kycAdminMessage: rows.kycAdminMessage ?? null,
        kycReviewNote: rows.kycReviewNote ?? null,
        kycDocumentsComplete: rows.kycDocumentsComplete ?? null,
      }
    case 'waitlisted':
      return {
        status,
        label: 'Waitlist',
        explanation:
          "You're parked here for now. We'll notify you as soon as a spot opens.",
        submitted: false,
        incomplete: false,
        missing: [],
        rejectionReason,
        suspensionReason,
        rows,
        kycStatus: rows.kycStatus ?? null,
        kycAvailable: rows.kycAvailable ?? false,
        kycAdminMessage: rows.kycAdminMessage ?? null,
        kycReviewNote: rows.kycReviewNote ?? null,
        kycDocumentsComplete: rows.kycDocumentsComplete ?? null,
      }
    case 'approved':
      return {
        status,
        label: 'Approved',
        explanation:
          'Your application is approved. You can start accepting deliveries from the Driver Portal.',
        submitted: false,
        incomplete: false,
        missing: [],
        rejectionReason,
        suspensionReason,
        rows,
        kycStatus: rows.kycStatus ?? null,
        kycAvailable: rows.kycAvailable ?? false,
        kycAdminMessage: rows.kycAdminMessage ?? null,
        kycReviewNote: rows.kycReviewNote ?? null,
        kycDocumentsComplete: rows.kycDocumentsComplete ?? null,
      }
    case 'rejected':
      return {
        status,
        label: 'Rejected',
        explanation:
          'Your application was not approved this time. Contact support if you have questions or think something is wrong.',
        submitted: false,
        incomplete: false,
        missing: [],
        rejectionReason,
        suspensionReason,
        rows,
        kycStatus: rows.kycStatus ?? null,
        kycAvailable: rows.kycAvailable ?? false,
        kycAdminMessage: rows.kycAdminMessage ?? null,
        kycReviewNote: rows.kycReviewNote ?? null,
        kycDocumentsComplete: rows.kycDocumentsComplete ?? null,
      }
    case 'suspended':
      return {
        status,
        label: 'Suspended',
        explanation:
          'Your driver account is suspended. Contact support if you have questions.',
        submitted: false,
        incomplete: false,
        missing: [],
        rejectionReason,
        suspensionReason,
        rows,
        kycStatus: rows.kycStatus ?? null,
        kycAvailable: rows.kycAvailable ?? false,
        kycAdminMessage: rows.kycAdminMessage ?? null,
        kycReviewNote: rows.kycReviewNote ?? null,
        kycDocumentsComplete: rows.kycDocumentsComplete ?? null,
      }
    case 'deactivated':
      return {
        status,
        label: 'Deactivated',
        explanation:
          'Your driver account has been deactivated. Contact support if you think this is a mistake.',
        submitted: false,
        incomplete: false,
        missing: [],
        rejectionReason,
        suspensionReason,
        rows,
        kycStatus: rows.kycStatus ?? null,
        kycAvailable: rows.kycAvailable ?? false,
        kycAdminMessage: rows.kycAdminMessage ?? null,
        kycReviewNote: rows.kycReviewNote ?? null,
        kycDocumentsComplete: rows.kycDocumentsComplete ?? null,
      }
    case 'pending':
    default:
      if (allPresent) {
        return {
          status,
          label: 'Submitted',
          explanation:
            'We have received your application. We will review your details and documents and let you know the outcome.',
          submitted: true,
          incomplete: false,
          missing: [],
          rejectionReason,
          suspensionReason,
          rows,
          kycStatus: rows.kycStatus ?? null,
          kycAvailable: rows.kycAvailable ?? false,
          kycAdminMessage: rows.kycAdminMessage ?? null,
          kycReviewNote: rows.kycReviewNote ?? null,
          kycDocumentsComplete: rows.kycDocumentsComplete ?? null,
        }
      }
      return {
        status,
        label: 'Incomplete',
        explanation:
          'Your application is not finished yet. Complete the missing items below, then submit it for review.',
        submitted: false,
        incomplete: true,
        missing,
        rejectionReason,
        suspensionReason,
        rows,
        kycStatus: rows.kycStatus ?? null,
        kycAvailable: rows.kycAvailable ?? false,
        kycAdminMessage: rows.kycAdminMessage ?? null,
        kycReviewNote: rows.kycReviewNote ?? null,
        kycDocumentsComplete: rows.kycDocumentsComplete ?? null,
      }
  }
}

/** Load the driver's rows and compute the application status. */
export async function loadApplicationSummary(
  userId: string,
): Promise<ApplicationSummary> {
  const rows = await loadDriverRows(userId)
  // Identity verification: loaded here (dynamic import) rather
  // than in loadDriverRows, because kycData.ts imports this module
  // — a static import would be a cycle. isKycAvailable() tells
  // "no row" apart from "migration 0017 not applied yet": when
  // the migration is missing, loadKycStatus() returns null and
  // kycSubmitted stays null, so the KYC item does not block the
  // application (graceful degradation). A genuine load error still
  // throws, like any other load failure.
  if (rows.driverProfile?.id) {
    const { isKycAvailable, loadKycStatus } = await import('./kycData')
    rows.kycAvailable = await isKycAvailable(rows.driverProfile.id)
    if (rows.kycAvailable) {
      const kyc = await loadKycStatus(rows.driverProfile.id)
      rows.kycStatus = kyc?.status ?? 'not_submitted'
      rows.kycSubmitted = kyc !== null && kyc.status !== 'not_submitted'
      rows.kycAdminMessage = kyc?.admin_message ?? null
      rows.kycReviewNote = kyc?.review_note ?? null
      rows.kycDocumentsComplete = kyc
        ? allKycDocumentsSigned(kyc.document_signatures)
        : false
    }
  }
  return computeApplicationStatus(rows)
}

/**
 * Which parts of the Driver Portal a driver may use, from their
 * application summary (KYC-first flow, 2026-12-04).
 *
 * - 'accepted': the admin approved the driver (driver_profiles
 *   status 'approved'). Full portal. Approval itself already
 *   requires approved KYC (reviewDriver() + migration 0018), and
 *   already-approved drivers are unaffected by the KYC gate — so
 *   acceptance is decided by the profile status alone, never by
 *   re-checking KYC here.
 * - 'waitlisted': the admin approved the driver's KYC, so the
 *   driver is on the waitlist (migration 0022) — the portal is
 *   still closed. Home only, where the waitlist page lives, until
 *   a Super Admin approves them from the waitlist.
 * - 'underReview': the application is in (status 'under_review'
 *   with every Step 4 document signed — the final SUBMIT — or
 *   'pending' with every required item present AND documents
 *   signed)
 *   but the admin has not accepted yet — or the profile was
 *   rejected / suspended / deactivated. Home and the Application
 *   status page only; the working pages stay locked.
 * - 'needsKyc': the driver still has to finish (or resubmit) the
 *   KYC application — items missing, Step 4 documents not all
 *   signed yet, or the KYC review came back
 *   rejected / needs_info. The KYC form only.
 *
 * When migration 0017 has not been applied yet, kycStatus is null
 * and the decision falls back to the plain application items, so
 * a missing migration never locks a driver out.
 */
export type DriverAccess =
  | 'accepted'
  | 'underReview'
  | 'needsKyc'
  | 'waitlisted'

export function driverAccess(summary: ApplicationSummary): DriverAccess {
  if (summary.status === 'approved') return 'accepted'
  if (summary.status === 'waitlisted') return 'waitlisted'
  // KYC documents not all signed = final SUBMIT not done.
  // That covers both Step 3 submitted only (KYC 'pending',
  // Step 4 unsigned) and identity verification never
  // submitted at all (no driver_kyc row, 'not_submitted') —
  // the latter with a profile status left 'under_review'
  // locked Robin Leland out of the form entirely
  // (2026-12-12). Until every Step 4 document is signed the
  // driver is still finishing KYC and must be let back into
  // the form. Rejected/suspended/deactivated profiles keep
  // the status card below; approved/waitlisted above are
  // unaffected (an admin decision already stands). Null
  // (migration missing) never blocks.
  if (
    summary.kycDocumentsComplete === false &&
    (summary.status === 'pending' || summary.status === 'under_review')
  ) {
    return 'needsKyc'
  }
  if (summary.status === 'under_review') return 'underReview'
  if (
    summary.status === 'rejected' ||
    summary.status === 'suspended' ||
    summary.status === 'deactivated'
  ) {
    return 'underReview'
  }
  // Status 'pending': a rejected / needs-info KYC review means the
  // driver must resubmit, even though the other items are in.
  if (
    summary.kycStatus === 'rejected' ||
    summary.kycStatus === 'needs_info'
  ) {
    return 'needsKyc'
  }
  if (summary.submitted) return 'underReview'
  return 'needsKyc'
}

// ------------------------------------------------------------- documents --

/** File-name safe for a storage path: letters, numbers, dots, - and _. */
export function sanitiseFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file'
  return base.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-+/g, '-') || 'file'
}

export interface DocumentUploadResult {
  row: DriverDocumentRow
  /** Signed URL (60 seconds) to view the uploaded file. Never public. */
  viewUrl: string | null
}

/**
 * Validate and upload one driver document, then record it.
 * Path convention (enforced by storage policy): the first folder must
 * be the uploading user's Auth id:
 *   <auth-user-uuid>/<document-type>-<timestamp>-<file-name>
 * Re-upload replaces the file (upsert) and updates the existing row
 * for that document type instead of creating a duplicate.
 */
export async function uploadDriverDocument(
  userId: string,
  driverId: string,
  documentType: DocumentType,
  file: File,
): Promise<DocumentUploadResult> {
  if (!ALLOWED_DOCUMENT_TYPES.includes(file.type as (typeof ALLOWED_DOCUMENT_TYPES)[number])) {
    throw new Error(
      'That file type is not accepted. Upload a PDF, JPEG or PNG file.',
    )
  }
  // The ID photo is a photograph, not a document scan: image only.
  if (
    documentType === 'id_photo' &&
    file.type !== 'image/jpeg' &&
    file.type !== 'image/png'
  ) {
    throw new Error(
      'Upload a JPEG or PNG photo of your government-issued ID.',
    )
  }
  if (file.size > MAX_DOCUMENT_SIZE) {
    throw new Error(
      'That file is larger than 10 MB. Upload a smaller file.',
    )
  }

  const storagePath = `${userId}/${documentType}-${Date.now()}-${sanitiseFileName(file.name)}`
  const { error: uploadError } = await supabase.storage
    .from(DRIVER_DOCUMENTS_BUCKET)
    .upload(storagePath, file, { upsert: true })
  if (uploadError) throw uploadError

  // One row per document type: update the existing row if there is one.
  const { data: existing } = await supabase
    .from('driver_documents')
    .select('*')
    .eq('driver_id', driverId)
    .eq('document_type', documentType)
    .maybeSingle()

  let row: DriverDocumentRow | null
  if (existing) {
    // Re-upload: only the file fields change. status is deliberately
    // NOT reset here — the guard_document_review() trigger blocks
    // non-admins from changing a review outcome, so a document an
    // admin has already looked at keeps its status and the admin
    // re-reviews the new file.
    const { data, error } = await supabase
      .from('driver_documents')
      .update({
        storage_bucket: DRIVER_DOCUMENTS_BUCKET,
        storage_path: storagePath,
        file_name: file.name,
      })
      .eq('id', existing.id)
      .select()
      .single()
    if (error) throw error
    row = data
  } else {
    const { data, error } = await supabase
      .from('driver_documents')
      .insert({
        driver_id: driverId,
        document_type: documentType,
        storage_bucket: DRIVER_DOCUMENTS_BUCKET,
        storage_path: storagePath,
        file_name: file.name,
        status: 'pending',
      })
      .select()
      .single()
    if (error) throw error
    row = data
  }

  const { data: signed } = await supabase.storage
    .from(DRIVER_DOCUMENTS_BUCKET)
    .createSignedUrl(storagePath, 60)
  return { row, viewUrl: signed?.signedUrl ?? null }
}

/** Short-lived signed URL (60 seconds) to view a stored document. */
export async function createDocumentViewUrl(
  storagePath: string,
): Promise<string | null> {
  const { data, error } = await supabase.storage
    .from(DRIVER_DOCUMENTS_BUCKET)
    .createSignedUrl(storagePath, 60)
  if (error) return null
  return data.signedUrl
}

// -------------------------------------------------------- payout account ---

// Bank / payment details, entered at the KYC ("Payment details")
// step of onboarding and editable later from the Profile page.
//
// SECURITY — non-negotiable (see docs/BACKEND.md):
// * The full account number and the routing number are NEVER shown
//   anywhere in the UI. The UI shows the bank name plus the last 4
//   digits of the account number only (maskAccountNumber); the
//   routing number is never displayed at all.
// * Account / routing numbers are NEVER written to logs, audit rows
//   or error messages. No audit row is written for payout-account
//   saves at all — only the driver saving their own details.
// * The table itself (driver_payout_accounts) is added by migration
//   0007, which is PROPOSED and NOT yet applied. Until then every
//   query against it fails with PostgREST PGRST205 ("Could not find
//   the table"). Callers must treat that as "not set up yet" —
//   onboarding and Profile show a plain-language notice and never
//   block on it (see isMissingTableError).

export interface PayoutAccountInput {
  bankName: string
  accountHolderName: string
  accountNumber: string
  routingNumber: string
}

/** True when a Supabase error means the table does not exist yet
 *  (PostgREST PGRST205) — i.e. migration 0007 has not been applied. */
export function isMissingTableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const record = err as { code?: unknown; message?: unknown }
  if (record.code === 'PGRST205') return true
  return (
    typeof record.message === 'string' &&
    record.message.includes('Could not find the table')
  )
}

/** The plain-language notice shown when the payout setup has not
 *  been applied yet (migration 0007). */
export const PAYOUT_SETUP_NOT_APPLIED_NOTICE =
  'Payment details can’t be saved yet — the payout setup hasn’t been applied. You can still submit your application and add them later from your Profile.'

/** Mask an account number for display: "••••1234" (last 4 digits
 *  only). Never display a full account number anywhere. */
export function maskAccountNumber(accountNumber: string): string {
  const digits = accountNumber.replace(/\D/g, '')
  return `••••${digits.slice(-4)}`
}

/** Validate payout-account input. Returns the first problem in plain
 *  language, or null when the input is valid. */
export function validatePayoutAccount(
  input: PayoutAccountInput,
): string | null {
  if (!input.bankName.trim()) return 'Enter your bank name.'
  if (!input.accountHolderName.trim()) {
    return 'Enter the account holder name.'
  }
  const accountDigits = input.accountNumber.replace(/\D/g, '')
  if (accountDigits.length < 4 || accountDigits.length > 17) {
    return 'Enter a valid account number (4 to 17 digits).'
  }
  if (!/^\d{9}$/.test(input.routingNumber.replace(/\D/g, ''))) {
    return 'Enter the 9-digit routing number for your bank.'
  }
  return null
}

/**
 * Load the driver's payout account, or null when none is saved.
 * Throws on any error other than a missing table — callers use
 * isMissingTableError() to tell "not set up yet" apart from a real
 * failure.
 */
export async function loadPayoutAccount(
  driverId: string,
): Promise<DriverPayoutAccountRow | null> {
  const { data, error } = await supabase
    .from('driver_payout_accounts')
    .select('*')
    .eq('driver_id', driverId)
    .maybeSingle()
  if (error) throw error
  return (data ?? null) as DriverPayoutAccountRow | null
}

/**
 * Save the driver's payout account (upsert on the unique driver_id).
 * The values are written to the driver's own row only — RLS allows a
 * driver to insert/update their own row and no one else's. No audit
 * row is written and nothing is logged: account and routing numbers
 * must never appear in logs, audit rows or error messages.
 */
export async function savePayoutAccount(
  driverId: string,
  input: PayoutAccountInput,
): Promise<DriverPayoutAccountRow> {
  const problem = validatePayoutAccount(input)
  if (problem) throw new Error(problem)
  const { data, error } = await supabase
    .from('driver_payout_accounts')
    .upsert(
      {
        driver_id: driverId,
        bank_name: input.bankName.trim(),
        account_holder_name: input.accountHolderName.trim(),
        account_number: input.accountNumber.replace(/\D/g, ''),
        routing_number: input.routingNumber.replace(/\D/g, ''),
        payment_method: 'bank_transfer',
      },
      { onConflict: 'driver_id' },
    )
    .select()
    .single()
  if (error) throw error
  return data as DriverPayoutAccountRow
}
