// Driver application — the one KYC form (KYC-first flow,
// 2026-12-04), rebuilt as a hub + four steps (2026-12-08).
//
// The hub ("Sign Up") lists the four steps — Personal details,
// Auto insurance, Identity verification, Documents — and each
// step opens its own screens. Progress is saved per screen to
// the database (profiles / driver_profiles / driver_vehicles /
// driver_payout_accounts / driver_kyc), so an incomplete
// application can be resumed later. On mount, any existing rows
// are loaded and the form is pre-filled.
//
// This file is the SHELL: it owns ALL state (KycCtx) and every
// save, and renders the hub or one open step. The step
// components only render, validate their own screen, and call
// the save callbacks — they never touch the database directly.
//
// The submit on Step 4 never touches driver_profiles.status:
// the RLS trigger forbids drivers from changing their own
// approval status. Status stays 'pending' until an admin acts.
//
// The rebuilt-KYC details (migration 0023) ARE persisted: the
// communications email, the licence "State issued", the
// electronic signature, the document signatures and the NDA
// acceptance, plus the back-of-licence photo link, are saved
// through save_kyc_details() — right after submit_kyc() in the
// Step 3 submit and again at the Step 4 SUBMIT (see
// submitIdentity() / finishApplication()). Local storage
// (scoped by auth user id, same pattern as the video path) is
// only the pre-submit fallback: values typed but not yet saved
// survive a reload, and the database values overwrite them once
// loaded (see load()). Local — not session — storage on
// purpose: on a phone the camera/photo picker commonly kills
// the web page process, and session storage dies with the
// process, wiping the in-progress form; local storage is
// persisted to disk and survives the kill. For phones whose
// browser clears even local storage when the tab closes, the
// same pre-submit state is also mirrored to a database draft
// (driver_profiles.kyc_draft, migration 0028) as the driver
// goes, and load() falls back to it — so closing the tab never
// loses the form on any phone.
//
// The Payment details step needs the driver_payout_accounts
// table (migration 0007). Until 0007 is applied the step shows a
// plain-language notice and the application can still be
// submitted without payment details — the application is NEVER
// blocked on a missing table. The driver can add them later from
// their Profile.
//
// The Identity verification step needs migration 0017
// (driver_kyc table, kyc-videos bucket, masked_kyc() RPC). Until
// 0017 is applied the step shows a plain-language "not set up
// yet" state and the application can still be submitted without
// it — the application is NEVER blocked on a missing migration
// either. The SSN is never displayed back in full after submit
// (last 4 only); the video is watched by a human reviewer, with
// no automatic face matching. NO Persona anywhere.

import { useCallback, useEffect, useRef, useState } from 'react'
import { getCurrentUser, supabase } from '../../lib/supabase'
import {
  createDocumentViewUrl,
  ensureDriverProfile,
  isMissingTableError,
  loadDriverRows,
  loadPayoutAccount,
  savePayoutAccount,
  uploadDriverDocument,
  validatePayoutAccount,
} from '../../lib/driverProfile'
import {
  clearPendingUpload,
  clearPendingVideo,
  isPermanentUploadError,
  listPendingUploads,
  listPendingVideos,
  prepareDocumentFile,
  stashPendingUpload,
} from '../../lib/pendingUploads'
import {
  isKycAvailable,
  isKycNotAppliedError,
  loadKycDraft,
  loadKycStatus,
  saveKycDetails,
  saveKycDraft,
  submitKyc,
  uploadKycVideo,
  validateSsn,
  type KycDocumentSignature,
  type KycDraft,
  type KycRecord,
} from '../../lib/kycData'
import { KYC_DOCUMENTS } from '../../lib/kycDocuments'
import { errorMessage } from '../../lib/format'
import type {
  DocumentType,
  DriverDocumentRow,
  DriverPayoutAccountRow,
} from '../../lib/database.types'
import { useDriver } from '../../state/driver'
import LoadingScreen from '../../components/LoadingScreen'
import './kyc/kyc.css'
import KycHub from './kyc/KycHub'
import StepPersonal from './kyc/StepPersonal'
import StepInsurance from './kyc/StepInsurance'
import StepIdentity from './kyc/StepIdentity'
import StepDocuments from './kyc/StepDocuments'
import {
  KYC_STEPS,
  type HubStepState,
  type KycCtx,
  type KycForm,
  type KycStepId,
  type SavedAccountInfo,
} from './kyc/types'

/** Local-storage key for the pending KYC video path (see below). */
const VIDEO_PATH_KEY = 'toggle-driver-kyc-video-path'
/** Local-storage keys for the values with no database column,
 *  all scoped by auth user id (same { userId, value } shape as
 *  the video path). */
const COMMS_EMAIL_KEY = 'toggle-driver-kyc-comms-email'
const LICENCE_STATE_KEY = 'toggle-driver-kyc-licence-state'
const SIGNATURE_KEY = 'toggle-driver-kyc-signature'
const DOC_SIGNED_KEY = 'toggle-driver-kyc-doc-signed'
const DOC_SIGNED_AT_KEY = 'toggle-driver-kyc-doc-signed-at'
const NDA_ACCEPTED_KEY = 'toggle-driver-kyc-nda-accepted'
/** Local-storage flag that the SSN screen was completed
 *  (SSN validated + date of birth saved). Step 1 completion
 *  used to depend on the in-memory SSN, so any page reload
 *  before the Step 3 submit wiped it and bounced the driver
 *  back to Personal details; this flag remembers that the
 *  screen passed. */
const SSN_ENTERED_KEY = 'toggle-driver-kyc-ssn-entered'
/** Local-storage key for the SSN value itself, stored like
 *  every other field (Ann, 2026-12-11: memory-only storage
 *  kept losing it on reloads). Also mirrored in the database
 *  draft; both copies are cleared once the SSN is on file
 *  (Step 3 submit) and at the final SUBMIT. */
const SSN_KEY = 'toggle-driver-kyc-ssn'
/** Local-storage key for the in-progress Step 1 form
 *  (Personal details), remembered as the driver types. The
 *  proof-of-address upload on the Address screen opens the
 *  camera/photo picker, and on a phone that commonly reloads
 *  the page — before this, the form lived in memory only, so
 *  the reload wiped everything typed but not yet saved (each
 *  screen saves to the database only when the driver taps
 *  NEXT) and the step restarted at the first screen. The
 *  database values loaded below win whenever they are present;
 *  local storage is only the fallback for values not yet saved.
 *  The bank account/routing numbers are stored here like every
 *  other field (Ann, 2026-12-11). */
const FORM_KEY = 'toggle-driver-kyc-form'
/** Licence number confirmation (Driver's licence screen) —
 *  the number itself is in the database, but the confirm
 *  field is separate shell state, so it is remembered the
 *  same way. */
const LICENCE_CONFIRM_KEY = 'toggle-driver-kyc-licence-confirm'
/** Local-storage key prefix for the sub-screen the driver
 *  was on in each step (step id appended) — so a page reload
 *  reopens the step on that screen instead of its first one. */
const SCREEN_KEY_PREFIX = 'toggle-driver-kyc-screen-'
/** Local-storage key for which step was open ('hub' or a step
 *  id) — so a page reload mid-step reopens that step instead
 *  of dumping the driver back on the steps page. On a
 *  low-memory phone, opening the photo picker during an upload
 *  commonly kills and reloads the page; without this the
 *  driver landed back on the hub's START button every upload
 *  even though their entries were saved. */
const VIEW_KEY = 'toggle-driver-kyc-view'
/** The last upload error per document type. An upload error
 *  is otherwise memory-only, so a page reload wipes it and
 *  the driver sees "No file uploaded yet" with no explanation.
 *  Remembering it means a failed upload still says why after
 *  a reload. Cleared when a new file is picked or the upload
 *  succeeds, and at the final submit. */
const DOC_ERROR_KEY = 'toggle-driver-kyc-doc-error'

function recallDocErrors(
  userId: string,
): Partial<Record<DocumentType, string>> {
  return (
    recallLocal<Partial<Record<DocumentType, string>>>(
      DOC_ERROR_KEY,
      userId,
    ) ?? {}
  )
}

function rememberDocError(
  userId: string,
  type: DocumentType,
  message: string,
) {
  rememberLocal(DOC_ERROR_KEY, userId, {
    ...recallDocErrors(userId),
    [type]: message,
  })
}

function forgetDocError(userId: string, type: DocumentType) {
  const rest = recallDocErrors(userId)
  delete rest[type]
  rememberLocal(DOC_ERROR_KEY, userId, rest)
}

function forgetDocErrors() {
  try {
    window.localStorage.removeItem(DOC_ERROR_KEY)
  } catch {
    // Nothing to clean up.
  }
}

/**
 * True when the in-progress form holds nothing the driver
 * typed yet — every field blank (the vehicle type is still
 * the 'Sedan' default, so it does not count). An empty form
 * must never overwrite a saved one.
 */
function isFormEmpty(form: KycForm): boolean {
  return (
    !form.firstName.trim() &&
    !form.lastName.trim() &&
    !form.phone.trim() &&
    !form.dateOfBirth &&
    !form.addressLine1.trim() &&
    !form.addressLine2.trim() &&
    !form.city.trim() &&
    !form.state.trim() &&
    !form.postalCode.trim() &&
    !form.licenceNumber.trim() &&
    !form.licenceExpiry &&
    !form.make.trim() &&
    !form.model.trim() &&
    !form.year.trim() &&
    !form.colour.trim() &&
    !form.licencePlate.trim() &&
    !form.bankName.trim() &&
    !form.accountHolderName.trim() &&
    !form.accountNumber.trim() &&
    !form.routingNumber.trim()
  )
}

const EMPTY_FORM: KycForm = {
  firstName: '',
  lastName: '',
  phone: '',
  dateOfBirth: '',
  addressLine1: '',
  addressLine2: '',
  city: '',
  state: '',
  postalCode: '',
  licenceNumber: '',
  licenceExpiry: '',
  vehicleType: 'Sedan',
  make: '',
  model: '',
  year: '',
  colour: '',
  licencePlate: '',
  bankName: '',
  accountHolderName: '',
  accountNumber: '',
  routingNumber: '',
}

function digitsOnly(value: string): string {
  return value.replace(/\D/g, '')
}

/**
 * Remember / recall a shell-only value in local storage,
 * scoped to the signed-in user so it never leaks across
 * accounts on a shared device.
 *
 * Local storage — not session storage — on purpose: on a
 * phone, opening the camera/photo picker commonly kills the
 * web page process to free memory, and session storage dies
 * with the process, wiping the in-progress form (that is the
 * "upload resets the form" bug on mobile — it never happens
 * on desktop because the page is never killed there). Local
 * storage is persisted to disk, so it survives the kill and
 * the form restores after the reload.
 */
function rememberLocal<T>(key: string, userId: string, value: T) {
  try {
    window.localStorage.setItem(
      key,
      JSON.stringify({ userId, value }),
    )
  } catch {
    // Storage unavailable (private mode) — in-memory still works.
  }
}

function recallLocal<T>(key: string, userId: string): T | null {
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return null
    const saved = JSON.parse(raw) as { userId?: unknown; value?: unknown }
    if (saved.userId === userId) return saved.value as T
  } catch {
    // Corrupt entry — ignore it.
  }
  return null
}

function rememberVideoPath(userId: string, path: string) {
  rememberLocal(VIDEO_PATH_KEY, userId, path)
}

function recallVideoPath(userId: string): string | null {
  return recallLocal<string>(VIDEO_PATH_KEY, userId)
}

function forgetVideoPath() {
  try {
    window.localStorage.removeItem(VIDEO_PATH_KEY)
  } catch {
    // Nothing to clean up.
  }
}

function forgetSsnEntered() {
  try {
    window.localStorage.removeItem(SSN_ENTERED_KEY)
  } catch {
    // Nothing to clean up.
  }
}

function forgetSsn() {
  try {
    window.localStorage.removeItem(SSN_KEY)
  } catch {
    // Nothing to clean up.
  }
}

function forgetForm() {
  try {
    window.localStorage.removeItem(FORM_KEY)
  } catch {
    // Nothing to clean up.
  }
}

function forgetLicenceConfirm() {
  try {
    window.localStorage.removeItem(LICENCE_CONFIRM_KEY)
  } catch {
    // Nothing to clean up.
  }
}

function forgetScreens() {
  try {
    for (const stepId of [1, 2, 3, 4]) {
      window.localStorage.removeItem(`${SCREEN_KEY_PREFIX}${stepId}`)
    }
  } catch {
    // Nothing to clean up.
  }
}

function forgetView() {
  try {
    window.localStorage.removeItem(VIEW_KEY)
  } catch {
    // Nothing to clean up.
  }
}

export default function KycApplication() {
  const { setDriver } = useDriver()
  const [view, setView] = useState<'hub' | KycStepId>('hub')
  /** The sub-screen the driver was last on in each step,
   *  remembered across reloads (see reportScreen) so a step
   *  reopens where the driver left off instead of at its first
   *  screen. */
  const [stepScreens, setStepScreens] = useState<
    Partial<Record<KycStepId, string>>
  >({})
  const [form, setForm] = useState<KycForm>(EMPTY_FORM)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>(
    {},
  )
  const [saveError, setSaveErrorState] = useState<string | undefined>(
    undefined,
  )
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [driverId, setDriverId] = useState<string | null>(null)
  const [documents, setDocuments] = useState<DriverDocumentRow[]>([])
  const [uploading, setUploading] = useState<
    Partial<Record<DocumentType, boolean>>
  >({})
  const [docError, setDocError] = useState<
    Partial<Record<DocumentType, string>>
  >({})
  /** True when the payout setup (migration 0007) has not been
   *  applied yet — the Payment screen is then a notice, never a
   *  block. */
  const [paymentUnavailable, setPaymentUnavailable] = useState(false)
  /** The saved payout account, if one exists. Its full account /
   *  routing numbers pre-fill the Payment screen like every
   *  other stored field (Ann, 2026-12-11). */
  const [savedAccount, setSavedAccount] =
    useState<DriverPayoutAccountRow | null>(null)
  /**
   * Identity verification (KYC, migration 0017). The SSN is
   * stored like every other field (local storage + database
   * draft) until Step 3 submits it, then the stored copies are
   * cleared. kycUnavailable is true when migration 0017 has not
   * been applied yet: the step is then a notice, never a block.
   */
  const [ssn, setSsn] = useState('')
  const [confirmSsn, setConfirmSsn] = useState('')
  const [showSsn, setShowSsn] = useState(false)
  const [licenceConfirm, setLicenceConfirm] = useState('')
  const [showLicence, setShowLicence] = useState(false)
  const [videoPath, setVideoPath] = useState<string | null>(null)
  const [kycRecord, setKycRecord] = useState<KycRecord | null>(null)
  const [kycUnavailable, setKycUnavailable] = useState(false)
  /** The signed-in user's Auth id, for scoping local storage. */
  const [authUserId, setAuthUserId] = useState<string | null>(null)
  /**
   * True once load() has restored the saved values into state
   * (set right after the setForm() restore in load()). The
   * remember effects below only run after a successful
   * restore. The old `loading` guard did not cover a failed
   * load: the finally sets loading false even when load()
   * throws before restoring, so the effects would remember
   * the still-empty defaults and wipe the saved values — the
   * driver would come back to an empty form after the next
   * load even though they had typed everything. The screen
   * restore survived because it is set before the failing
   * calls, which is exactly the confusing state Ann saw:
   * back on the Address tab with every field empty.
   */
  const restoredRef = useRef(false)
  /** The step that was open when the page last unloaded (see
   *  VIEW_KEY), read in load() and reopened once loading
   *  finishes and step completion is known — so an upload
   *  reload on a low-memory phone lands back on the same step
   *  instead of the hub. Null when there is nothing to reopen
   *  (the driver was on the hub). */
  const pendingViewRef = useRef<KycStepId | null>(null)
  // ---- Rebuilt-KYC details (migration 0023). Persisted through
  // save_kyc_details() at the Step 3 submit and the Step 4 SUBMIT
  // (see submitIdentity() / finishApplication()); local storage
  // below is only the pre-submit fallback, overwritten by the
  // database values once load() has them.
  const [commsEmail, setCommsEmail] = useState('')
  const [licenceState, setLicenceState] = useState('')
  const [signature, setSignature] = useState('')
  const [docSigned, setDocSigned] = useState<Record<string, boolean>>({})
  /** When each Step 4 document was signed (ISO timestamp), so the
   *  saved signature keeps its real signing time instead of the
   *  time of the next save. Restored from document_signatures. */
  const [docSignedAt, setDocSignedAt] = useState<Record<string, string>>(
    {},
  )
  const [ndaAccepted, setNdaAccepted] = useState(false)
  /** True once the SSN screen passed (see SSN_ENTERED_KEY):
   *  remembers Step 1 completion across a page reload. */
  const [ssnEntered, setSsnEntered] = useState(false)

  // Persist the pre-submit values whenever they change (after the
  // initial load, so the recall in load() is never overwritten
  // with the empty defaults).
  useEffect(() => {
    if (!loading && authUserId && restoredRef.current) {
      rememberLocal(COMMS_EMAIL_KEY, authUserId, commsEmail)
    }
  }, [commsEmail, authUserId, loading])
  useEffect(() => {
    if (!loading && authUserId && restoredRef.current) {
      rememberLocal(LICENCE_STATE_KEY, authUserId, licenceState)
    }
  }, [licenceState, authUserId, loading])
  useEffect(() => {
    if (!loading && authUserId && restoredRef.current) {
      rememberLocal(SIGNATURE_KEY, authUserId, signature)
    }
  }, [signature, authUserId, loading])
  useEffect(() => {
    if (!loading && authUserId && restoredRef.current) {
      rememberLocal(DOC_SIGNED_KEY, authUserId, docSigned)
    }
  }, [docSigned, authUserId, loading])
  useEffect(() => {
    if (!loading && authUserId && restoredRef.current) {
      rememberLocal(DOC_SIGNED_AT_KEY, authUserId, docSignedAt)
    }
  }, [docSignedAt, authUserId, loading])
  useEffect(() => {
    if (!loading && authUserId && restoredRef.current) {
      rememberLocal(NDA_ACCEPTED_KEY, authUserId, ndaAccepted)
    }
  }, [ndaAccepted, authUserId, loading])
  // The SSN is stored like every other field (Ann, 2026-12-11),
  // so a page reload never loses it before the Step 3 submit.
  useEffect(() => {
    if (!loading && authUserId && restoredRef.current) {
      rememberLocal(SSN_KEY, authUserId, ssn)
    }
  }, [ssn, authUserId, loading])

  // Remember which sub-screen of a step the driver is on, so
  // a page reload reopens the step there instead of at its
  // first screen. Stored per step, scoped by user, same pattern
  // as the in-progress form.
  const reportScreen = useCallback(
    (stepId: KycStepId, screen: string) => {
      if (!authUserId) return
      rememberLocal(`${SCREEN_KEY_PREFIX}${stepId}`, authUserId, screen)
      setStepScreens((prev) => ({ ...prev, [stepId]: screen }))
    },
    [authUserId],
  )

  // Remember the in-progress Step 1 form as the driver types
  // (after the initial load, so the recall in load() is never
  // overwritten with the empty defaults). Every field is stored,
  // including the bank account / routing numbers (Ann,
  // 2026-12-11). An entirely empty form is never remembered: it
  // means the restore did not run, not that the driver cleared
  // everything, and remembering it would wipe the saved entries.
  useEffect(() => {
    if (!loading && authUserId && restoredRef.current) {
      if (isFormEmpty(form)) return
      rememberLocal(FORM_KEY, authUserId, form)
    }
  }, [form, authUserId, loading])
  useEffect(() => {
    if (!loading && authUserId && restoredRef.current) {
      rememberLocal(LICENCE_CONFIRM_KEY, authUserId, licenceConfirm)
    }
  }, [licenceConfirm, authUserId, loading])

  // Remember which step is open, so a reload mid-step (an
  // upload on a low-memory phone) reopens it instead of the
  // hub. Guarded by restoredRef like the other remember
  // effects, so the initial 'hub' never overwrites the
  // remembered step before load() reads it.
  useEffect(() => {
    if (!loading && authUserId && restoredRef.current) {
      rememberLocal(VIEW_KEY, authUserId, String(view))
    }
  }, [view, authUserId, loading])

  // Mirror the same in-progress state to the database draft
  // (migration 0028), debounced, so closing the tab never loses
  // the form on phones whose browser clears local storage when
  // the tab closes. Local storage above stays the instant
  // on-device copy; this is the durable backstop load() falls
  // back to. Every field is included, SSN and bank numbers too
  // (Ann, 2026-12-11). Best-effort: a failed write changes
  // nothing. Only after
  // load() has restored (restoredRef) and the driver row is
  // known, so a not-yet-restored empty state can never
  // overwrite a good draft.
  const lastDraftRef = useRef('')
  useEffect(() => {
    if (loading || !driverId || !restoredRef.current) return
    const draft: KycDraft = {
      form: isFormEmpty(form)
        ? null
        : (form as unknown as Record<string, string>),
      commsEmail,
      licenceState,
      signature,
      docSigned,
      docSignedAt,
      ndaAccepted,
      licenceConfirm,
      ssnEntered,
      ssn,
      screens: Object.fromEntries(
        Object.entries(stepScreens).filter(([, screen]) => screen),
      ) as Record<string, string>,
      videoPath,
      view: String(view),
    }
    const serialized = JSON.stringify(draft)
    if (serialized === lastDraftRef.current) return
    const timer = window.setTimeout(() => {
      lastDraftRef.current = serialized
      void saveKycDraft(driverId, draft)
    }, 700)
    return () => window.clearTimeout(timer)
  }, [
    loading,
    driverId,
    form,
    commsEmail,
    licenceState,
    signature,
    docSigned,
    docSignedAt,
    ndaAccepted,
    licenceConfirm,
    ssnEntered,
    ssn,
    stepScreens,
    videoPath,
    view,
  ])

  function updateForm(patch: Partial<KycForm>) {
    setForm((prev) => ({ ...prev, ...patch }))
  }

  function fieldError(key: string): string | undefined {
    return fieldErrors[key]
  }

  function setFieldError(key: string, message?: string) {
    setFieldErrors((prev) => {
      if (!message) {
        if (!(key in prev)) return prev
        const next = { ...prev }
        delete next[key]
        return next
      }
      if (prev[key] === message) return prev
      return { ...prev, [key]: message }
    })
  }

  function setSaveError(message?: string) {
    setSaveErrorState(message)
  }

  /**
   * Finish any document upload that a page reload cut off. The
   * picked file was stashed on the device before uploading
   * (see onFile), so it is still here and can be uploaded now.
   * `loadedDocs` are the documents load() just read, so an
   * upload that did finish before the reload is not repeated.
   * A rejected file is dropped; anything else stays stashed
   * and retries on the next load.
   */
  async function resumePendingUploads(
    user: { id: string },
    driverId: string | null,
    loadedDocs: DriverDocumentRow[],
  ): Promise<void> {
    if (!driverId) return
    const pending = await listPendingUploads(user.id, driverId)
    for (const item of pending) {
      if (loadedDocs.some((d) => d.document_type === item.documentType)) {
        void clearPendingUpload(user.id, driverId, item.documentType)
        continue
      }
      setUploading((prev) => ({ ...prev, [item.documentType]: true }))
      setDocError((prev) => ({ ...prev, [item.documentType]: undefined }))
      forgetDocError(user.id, item.documentType)
      try {
        const ready = await prepareDocumentFile(
          new File([item.file], item.fileName, { type: item.file.type }),
        )
        const { row } = await uploadDriverDocument(
          user.id,
          driverId,
          item.documentType,
          ready,
        )
        setDocuments((prev) => {
          const rest = prev.filter(
            (d) => d.document_type !== item.documentType,
          )
          return [...rest, row]
        })
        void clearPendingUpload(user.id, driverId, item.documentType)
      } catch (err) {
        if (isPermanentUploadError(err)) {
          void clearPendingUpload(user.id, driverId, item.documentType)
        }
        const message =
          err instanceof Error ? err.message : 'Upload failed. Try again.'
        rememberDocError(user.id, item.documentType, message)
        setDocError((prev) => ({
          ...prev,
          [item.documentType]: message,
        }))
      } finally {
        setUploading((prev) => ({ ...prev, [item.documentType]: false }))
      }
    }
  }

  /**
   * Finish a selfie-video upload that a page reload cut off.
   * The video was stashed on the device before uploading
   * (see uploadKycVideo), so it is still here and can be
   * uploaded now. A failure keeps the stash — the next load
   * retries — and never blocks the application.
   */
  async function resumePendingVideo(userId: string): Promise<void> {
    const pending = await listPendingVideos(userId)
    const item = pending[0]
    if (!item) return
    if (!item.confirmed) {
      // Recorded but never confirmed ("Use this video" was
      // not tapped): never upload it on its own — a bad take
      // must never be sent by accident. Leave it stashed;
      // VideoCapture restores it as a preview on mount so the
      // driver can confirm or retake it.
      return
    }
    try {
      const path = await uploadKycVideo(item.file, item.fileName)
      // Remember it with the fresh user id (not onVideoReady:
      // inside load() the authUserId state is still stale, so
      // the session recall would be skipped and another reload
      // before submit would lose the video again).
      setVideoPath(path)
      rememberVideoPath(userId, path)
    } catch {
      // Keep the stash — the next load retries.
    }
  }

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const user = await getCurrentUser()
      if (!user) {
        setLoadError('You need to sign in to complete your application.')
        return
      }
      setAuthUserId(user.id)
      // The database draft (migration 0028): the same pre-submit
      // state, mirrored server-side as the driver goes. It is the
      // fallback behind local storage below — on phones whose
      // browser clears local storage when the tab closes (budget
      // Android, clear-on-exit browsers), local storage has
      // nothing and the draft restores the form instead.
      // Best-effort: null when there is no draft or the column
      // does not exist yet.
      const draft = await loadKycDraft(user.id)
      // Pre-submit values from this visit (or an earlier one —
      // local storage survives a closed tab on most phones, and
      // the database draft covers the rest), scoped to this user.
      // The database values loaded below overwrite these when
      // present — this is only the fallback for values not yet
      // saved.
      const savedEmail =
        recallLocal<string>(COMMS_EMAIL_KEY, user.id) ?? draft?.commsEmail
      if (savedEmail) setCommsEmail(savedEmail)
      const savedLicenceState =
        recallLocal<string>(LICENCE_STATE_KEY, user.id) ??
        draft?.licenceState
      if (savedLicenceState) setLicenceState(savedLicenceState)
      const savedSignature =
        recallLocal<string>(SIGNATURE_KEY, user.id) ?? draft?.signature
      if (savedSignature) setSignature(savedSignature)
      const savedDocSigned =
        recallLocal<Record<string, boolean>>(DOC_SIGNED_KEY, user.id) ??
        draft?.docSigned
      if (savedDocSigned) setDocSigned(savedDocSigned)
      const savedDocSignedAt =
        recallLocal<Record<string, string>>(DOC_SIGNED_AT_KEY, user.id) ??
        draft?.docSignedAt
      if (savedDocSignedAt) setDocSignedAt(savedDocSignedAt)
      const savedNda =
        recallLocal<boolean>(NDA_ACCEPTED_KEY, user.id) ??
        draft?.ndaAccepted
      if (savedNda) setNdaAccepted(savedNda)
      const savedSsnEntered =
        recallLocal<boolean>(SSN_ENTERED_KEY, user.id) ??
        draft?.ssnEntered
      if (savedSsnEntered) setSsnEntered(true)
      // The SSN is stored like every other field, so it comes
      // back after a reload instead of being re-asked. The
      // confirm field is pre-filled with the same value; editing
      // the SSN means the confirm must match again.
      const savedSsn =
        recallLocal<string>(SSN_KEY, user.id) ?? draft?.ssn
      if (savedSsn) {
        setSsn(savedSsn)
        setConfirmSsn(savedSsn)
      }
      const savedForm =
        recallLocal<Partial<KycForm>>(FORM_KEY, user.id) ??
        (draft?.form as Partial<KycForm> | null | undefined) ??
        null
      const savedLicenceConfirm =
        recallLocal<string>(LICENCE_CONFIRM_KEY, user.id) ??
        draft?.licenceConfirm
      if (savedLicenceConfirm) setLicenceConfirm(savedLicenceConfirm)
      const savedScreens: Partial<Record<KycStepId, string>> = {}
      for (const stepId of [1, 2, 3, 4] as const) {
        const saved =
          recallLocal<string>(`${SCREEN_KEY_PREFIX}${stepId}`, user.id) ??
          draft?.screens?.[String(stepId)]
        if (saved) savedScreens[stepId] = saved
      }
      setStepScreens(savedScreens)
      // Which step was open when the page last unloaded. Not
      // applied yet — step completion (and so whether the step
      // is unlocked) is only known once the rows below load.
      // The restore effect reopens it after loading finishes.
      const savedView =
        recallLocal<string>(VIEW_KEY, user.id) ?? draft?.view
      const savedViewStep = Number(savedView)
      pendingViewRef.current =
        savedViewStep === 1 ||
        savedViewStep === 2 ||
        savedViewStep === 3 ||
        savedViewStep === 4
          ? (savedViewStep as KycStepId)
          : null

      await ensureDriverProfile(user)
      const rows = await loadDriverRows(user.id)
      setDriverId(rows.driverProfile?.id ?? null)
      setDocuments(rows.documents)
      // Restore the last upload error for any document that
      // still has none — a failed upload must still say why
      // after a reload instead of silently showing "No file
      // uploaded yet".
      const savedErrors = recallDocErrors(user.id)
      const openErrors = Object.fromEntries(
        Object.entries(savedErrors).filter(
          ([type]) =>
            !rows.documents.some((d) => d.document_type === type),
        ),
      ) as Partial<Record<DocumentType, string>>
      if (Object.keys(openErrors).length > 0) setDocError(openErrors)
      const p = rows.profile
      const d = rows.driverProfile
      const v = rows.primaryVehicle
      // Database values win when present; the remembered
      // in-progress form fills the gaps (fields not yet saved
      // with NEXT). The vehicle type needs the vehicle row to
      // tell a real saved value from the 'Sedan' default: with
      // no vehicle row yet, the remembered choice stands.
      const pick = (db: string, remembered?: string) =>
        db ? db : (remembered ?? '')
      setForm({
        firstName: pick(p?.first_name ?? '', savedForm?.firstName),
        lastName: pick(p?.last_name ?? '', savedForm?.lastName),
        phone: pick(p?.phone ?? '', savedForm?.phone),
        dateOfBirth: pick(d?.date_of_birth ?? '', savedForm?.dateOfBirth),
        addressLine1: pick(d?.address_line1 ?? '', savedForm?.addressLine1),
        addressLine2: pick(d?.address_line2 ?? '', savedForm?.addressLine2),
        city: pick(d?.city ?? '', savedForm?.city),
        state: pick(d?.state ?? '', savedForm?.state),
        postalCode: pick(d?.postal_code ?? '', savedForm?.postalCode),
        licenceNumber: pick(
          d?.licence_number ?? '',
          savedForm?.licenceNumber,
        ),
        licenceExpiry: pick(
          d?.licence_expiry ?? '',
          savedForm?.licenceExpiry,
        ),
        vehicleType: v
          ? v.vehicle_type || 'Sedan'
          : (savedForm?.vehicleType ?? 'Sedan'),
        make: v ? (v.make ?? '') : (savedForm?.make ?? ''),
        model: v ? (v.model ?? '') : (savedForm?.model ?? ''),
        year: v ? (v.year ? String(v.year) : '') : (savedForm?.year ?? ''),
        colour: v ? (v.colour ?? '') : (savedForm?.colour ?? ''),
        licencePlate: v
          ? (v.licence_plate ?? '')
          : (savedForm?.licencePlate ?? ''),
        bankName: savedForm?.bankName ?? '',
        accountHolderName: savedForm?.accountHolderName ?? '',
        accountNumber: savedForm?.accountNumber ?? '',
        routingNumber: savedForm?.routingNumber ?? '',
      })
      // The saved values are now in state — only from here may
      // the remember effects below write them back (see
      // restoredRef). If load() had failed before this point,
      // the state would still be the empty defaults and
      // remembering them would wipe the saved entries.
      restoredRef.current = true
      // Payment details: pre-filled from the saved account like
      // every other stored field, numbers included (Ann,
      // 2026-12-11); a newer unsaved edit in the draft wins. A
      // missing table (migration 0007 not applied yet) is a
      // notice, not a failure.
      if (rows.driverProfile?.id) {
        try {
          const account = await loadPayoutAccount(rows.driverProfile.id)
          setSavedAccount(account)
          if (account) {
            setForm((prev) => ({
              ...prev,
              bankName: prev.bankName || account.bank_name,
              accountHolderName:
                prev.accountHolderName || account.account_holder_name,
              accountNumber: prev.accountNumber || account.account_number,
              routingNumber: prev.routingNumber || account.routing_number,
            }))
          }
        } catch (err) {
          if (isMissingTableError(err)) {
            setPaymentUnavailable(true)
          } else {
            throw err
          }
        }
        // Identity verification: a missing setup (migration 0017
        // not applied yet) is a notice, not a failure — the step
        // shows "not set up yet" and the application is never blocked
        // on it. Any other load failure degrades the same way
        // rather than blocking the whole application.
        try {
          const available = await isKycAvailable(rows.driverProfile.id)
          if (!available) {
            setKycUnavailable(true)
          } else {
            const kyc = await loadKycStatus(rows.driverProfile.id)
            setKycRecord(kyc)
            // Rebuilt-KYC details (migration 0023): the database
            // values win over the session recall above whenever
            // they are present. A missing / empty database value
            // means "not saved yet", so the session value stands.
            // nda_accepted_at is the "accepted" signal: the column
            // itself defaults to false, so a false stored value
            // must never clobber a session acceptance that has not
            // been saved yet.
            if (kyc) {
              if (kyc.comms_email) setCommsEmail(kyc.comms_email)
              if (kyc.licence_state_issued) {
                setLicenceState(kyc.licence_state_issued)
              }
              if (kyc.electronic_signature) {
                setSignature(kyc.electronic_signature)
              }
              if (kyc.nda_accepted_at) setNdaAccepted(true)
              const signedKeys = Object.keys(kyc.document_signatures)
              if (signedKeys.length > 0) {
                const restoredSigned: Record<string, boolean> = {}
                const restoredAt: Record<string, string> = {}
                for (const key of signedKeys) {
                  restoredSigned[key] = true
                  restoredAt[key] =
                    kyc.document_signatures[key].signed_at
                }
                setDocSigned(restoredSigned)
                setDocSignedAt(restoredAt)
              }
            }
            if (kyc?.video_path) {
              setVideoPath(kyc.video_path)
              // A video already landed — drop any stale stash.
              void clearPendingVideo(user.id)
            } else {
              // No submitted video yet — restore an upload from
              // this visit (for example after leaving the step or
              // reloading the page) if there is one. Local storage
              // first, then the database draft (for phones whose
              // browser cleared local storage).
              const saved = recallVideoPath(user.id) ?? draft?.videoPath
              if (saved) {
                setVideoPath(saved)
                void clearPendingVideo(user.id)
              } else {
                // Otherwise finish a video upload that a page
                // reload cut off (stashed on the device when it
                // was picked or recorded).
                await resumePendingVideo(user.id)
              }
            }
          }
        } catch {
          setKycUnavailable(true)
        }
      }
      // Finish any document upload a page reload cut off (see
      // resumePendingUploads): the picked file was stashed on
      // the device before uploading, so it can be uploaded now
      // instead of showing as missing. A failed resume never
      // blocks the application — the stash stays and retries on
      // the next load.
      try {
        await resumePendingUploads(
          user,
          rows.driverProfile?.id ?? null,
          rows.documents,
        )
      } catch {
        // Ignore — see above.
      }
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : 'Could not load your application. Try again.',
      )
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // -------------------------------------------------------- derivation --

  /** The uploaded ID photo document, if any. */
  const idPhotoDoc = documents.find((d) => d.document_type === 'id_photo')

  /** The uploaded front-of-licence photo, if any. The application
   *  summary counts it as a required item, so Step 3 cannot be
   *  submitted without it (see submitIdentity()) — without it a
   *  driver who finished all four steps would land back on the
   *  hub instead of the under-review page. */
  const licencePhotoDoc = documents.find(
    (d) => d.document_type === 'drivers_licence',
  )

  /** The uploaded back-of-licence photo, if any (migration 0023). */
  const licenceBackPhotoDoc = documents.find(
    (d) => d.document_type === 'drivers_licence_back',
  )

  /**
   * The full Step 4 document-signature map for save_kyc_details():
   * EVERY signed document, each with the electronic signature
   * name and when it was signed — never just the newly signed
   * ones, so a re-save never drops a signature already stored.
   * A document signed before its time was recorded (or restored
   * without one) falls back to now.
   */
  function buildDocumentSignatures(): Record<string, KycDocumentSignature> {
    const now = new Date().toISOString()
    const out: Record<string, KycDocumentSignature> = {}
    for (const doc of KYC_DOCUMENTS) {
      if (!docSigned[doc.key]) continue
      out[doc.key] = {
        signature: signature.trim(),
        signed_at: docSignedAt[doc.key] ?? now,
      }
    }
    return out
  }

  /**
   * True when Step 3 has changes to submit: a new SSN typed, a
   * different video, or a different ID photo from the one already
   * submitted. When nothing changed and the review is already
   * pending or approved, submitIdentity() just returns true.
   */
  const kycChanged =
    Boolean(ssn) ||
    videoPath !== (kycRecord?.video_path ?? null) ||
    (idPhotoDoc?.id ?? null) !== (kycRecord?.id_document_id ?? null)

  /** Payment counts as done when an account is saved, or when
   *  the payout setup has not been applied yet (grace). */
  const paymentDone = savedAccount !== null || paymentUnavailable

  /**
   * SSN counts as done when a valid, matching SSN is typed in
   * memory, or one is already on file (kycRecord.ssn_last4) and
   * no new SSN was typed — the same rule saveSsnDob() enforces
   * on the SSN/DOB screen. A driver who skips the SSN screen
   * must NOT unlock Step 2. The SSN value is stored like every
   * other field, so a page reload restores it; ssnEntered (set
   * when the SSN screen passed) also keeps Step 1 done across
   * that reload.
   */
  const ssnOnFile = Boolean(kycRecord?.ssn_last4)
  const ssnDone =
    ssnEntered ||
    (ssn || confirmSsn || !ssnOnFile
      ? validateSsn(ssn) && digitsOnly(ssn) === digitsOnly(confirmSsn)
      : true)

  /**
   * Step 1 is done only when EVERY required sub-screen is
   * filled out: name, SSN/DOB, address, licence, payment,
   * signature, NDA. Optional rows do not count (proof of
   * address, and the communications email). "State issued" is
   * NOT required here because the licence screen does not
   * validate it — adding it to this derivation alone would
   * deadlock Step 2 for a driver who passed the screen.
   * Sequential unlocking is by the driver's own completion
   * only: there is no per-step admin review and no step-review
   * state in the database. A done step shows the check +
   * Completed on the hub and is locked against editing (Ann,
   * 2026-12-11), unless a review sends the application back.
   */
  const step1Done = Boolean(
    form.firstName.trim() &&
      form.lastName.trim() &&
      digitsOnly(form.phone).length >= 7 &&
      ssnDone &&
      form.dateOfBirth &&
      form.addressLine1.trim() &&
      form.city.trim() &&
      form.state.trim() &&
      form.postalCode.trim() &&
      form.licenceNumber.trim() &&
      form.licenceExpiry &&
      paymentDone &&
      signature.trim() &&
      ndaAccepted,
  )
  /**
   * Step 2 is done when the vehicle fields are filled out (year
   * in the same 1990–2100 range saveVehicle() enforces) and the
   * proof-of-insurance upload exists. The optional vehicle
   * registration upload does not count.
   */
  const step2Done = Boolean(
    form.make.trim() &&
      form.model.trim() &&
      form.year.trim() &&
      Number.isInteger(Number(form.year)) &&
      Number(form.year) >= 1990 &&
      Number(form.year) <= 2100 &&
      form.colour.trim() &&
      form.licencePlate.trim() &&
      documents.some((d) => d.document_type === 'vehicle_insurance'),
  )
  /**
   * Step 3 is done when identity verification is submitted
   * (status pending or approved). The same never-blocked grace
   * as paymentDone applies: when the KYC setup has not been
   * applied yet (kycUnavailable) the step counts as done so a
   * missing migration can never lock Step 4.
   */
  const step3Done =
    kycRecord?.status === 'pending' ||
    kycRecord?.status === 'approved' ||
    kycUnavailable
  /** Step 4 is done when all five documents are signed. */
  const step4Done = KYC_DOCUMENTS.every((doc) => docSigned[doc.key])

  const doneByStep = [step1Done, step2Done, step3Done, step4Done]
  const firstIncomplete = doneByStep.findIndex((done) => !done)
  const hubSteps: Array<{ id: KycStepId; state: HubStepState }> =
    KYC_STEPS.map((step, i) => {
      let state: HubStepState
      if (doneByStep[i]) {
        // Every completed step shows the check + Completed,
        // Step 1 included (Ann, 2026-12-11 — no under-review
        // box in place of Step 1 any more).
        state = 'done'
      } else if (i === firstIncomplete) {
        state = 'current'
      } else {
        state = 'locked'
      }
      return { id: step.id, state }
    })

  const kycStatus = kycRecord?.status ?? null
  const reviewState: 'needs_info' | 'rejected' | null =
    kycStatus === 'rejected' || kycStatus === 'needs_info'
      ? kycStatus
      : null
  const reviewNote: string | null =
    reviewState !== null ? (kycRecord?.review_note ?? null) : null

  /**
   * A submitted (done) step cannot be edited (Ann, 2026-12-11).
   * Two exceptions: Step 4 stays openable until the final
   * SUBMIT inside it, and when a review sends the application
   * back (needs info / rejected) every step reopens so the
   * driver can fix what was asked and resubmit.
   */
  function canOpenStep(id: KycStepId): boolean {
    const state = hubSteps.find((s) => s.id === id)?.state
    if (state === 'current') return true
    if (state === 'done') return id === 4 || reviewState !== null
    return false
  }

  function openStep(id: KycStepId) {
    if (!canOpenStep(id)) return
    setView(id)
    window.scrollTo(0, 0)
  }

  function exitStep() {
    setView('hub')
    window.scrollTo(0, 0)
  }

  // Reopen the step that was open when the page last unloaded
  // (see VIEW_KEY / pendingViewRef), once loading has finished
  // and step completion is known — so an upload reload on a
  // low-memory phone lands back on the same step (and, via the
  // remembered sub-screen, the same screen) instead of the
  // hub's START button. Same unlock guard as openStep: a
  // locked step is never reopened. Runs once — the pending
  // view is cleared either way.
  useEffect(() => {
    if (loading || loadError) return
    const step = pendingViewRef.current
    if (step === null) return
    pendingViewRef.current = null
    if (canOpenStep(step)) {
      setView(step)
      window.scrollTo(0, 0)
    }
    // hubSteps is read from the render where loading finished;
    // it is deliberately not a dependency (a new array every
    // render would re-run this constantly, and the pending view
    // is cleared on the first run regardless).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, loadError])

  // -------------------------------------------------------------- saving --

  /**
   * The payment input with any blank field filled from the saved
   * account, so a driver who only changes the bank name does not
   * have to re-enter the account and routing numbers.
   */
  function mergedPaymentInput() {
    return {
      bankName: form.bankName.trim() || savedAccount?.bank_name || '',
      accountHolderName:
        form.accountHolderName.trim() ||
        savedAccount?.account_holder_name ||
        '',
      accountNumber: form.accountNumber || savedAccount?.account_number || '',
      routingNumber: form.routingNumber || savedAccount?.routing_number || '',
    }
  }

  function paymentUnchanged(): boolean {
    if (savedAccount === null) return false
    const merged = mergedPaymentInput()
    return (
      merged.bankName === savedAccount.bank_name &&
      merged.accountHolderName === savedAccount.account_holder_name &&
      merged.accountNumber === savedAccount.account_number &&
      merged.routingNumber === savedAccount.routing_number
    )
  }

  function saveFailed(err: unknown, label: string): false {
    // Show the real reason, not the generic fallback: Supabase /
    // PostgREST failures are plain objects, not Error instances,
    // so the old `err instanceof Error` check hid them behind
    // "Could not save this step. Try again." The full error also
    // goes to the console so the cause can be diagnosed.
    console.error(label, err)
    setSaveErrorState(
      errorMessage(err) ?? 'Could not save this step. Try again.',
    )
    return false
  }

  /**
   * A direct PostgREST UPDATE returns no error when it matches
   * zero rows — the same silent failure that once broke KYC
   * decisions (fixed by migration 0021's decide_kyc RPC). Every
   * per-screen save below therefore reads the updated row back
   * (.select('id')) and throws when nothing came back, so a
   * failed write surfaces as a real error instead of reporting
   * success. The rows exist in practice (ensureDriverProfile()
   * creates them at load), so this only fires when something is
   * genuinely wrong.
   */
  function noRowUpdated(label: string): Error {
    return new Error(
      `${label} could not be saved — your driver record was not found. Try signing out and back in, then try again.`,
    )
  }

  async function requireUser() {
    const user = await getCurrentUser()
    if (!user) {
      setSaveErrorState('You need to sign in to save your application.')
      return null
    }
    return user
  }

  /** Step 1, Name screen: legal names + mobile phone. The
   *  communications email is saved with the KYC details
   *  (save_kyc_details(), migration 0023) at the Step 3 submit
   *  and the Step 4 SUBMIT — until then it lives in shell state
   *  + local storage. */
  async function saveName(): Promise<boolean> {
    if (!form.firstName.trim()) {
      setFieldError('firstName', 'Enter your first name.')
      return false
    }
    if (!form.lastName.trim()) {
      setFieldError('lastName', 'Enter your last name.')
      return false
    }
    if (digitsOnly(form.phone).length < 7) {
      setFieldError('phone', 'Enter a valid mobile phone number.')
      return false
    }
    const user = await requireUser()
    if (!user) return false
    setSaving(true)
    setSaveErrorState(undefined)
    try {
      const { data, error } = await supabase
        .from('profiles')
        .update({
          first_name: form.firstName.trim(),
          last_name: form.lastName.trim(),
          phone: form.phone.trim(),
        })
        .eq('id', user.id)
        .select('id')
      if (error) throw error
      if (!data || data.length === 0) throw noRowUpdated('Your name')
      setDriver({
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        phone: form.phone.trim(),
      })
      return true
    } catch (err) {
      return saveFailed(err, 'Could not save name')
    } finally {
      setSaving(false)
    }
  }

  /** Step 1, SSN/DOB screen: saves the date of birth to
   *  driver_profiles and stores the SSN immediately (local
   *  storage here, database draft via the mirror effect) like
   *  every other field, so a reload never loses it before the
   *  Step 3 submit sends it via submit_kyc(). */
  async function saveSsnDob(): Promise<boolean> {
    const ssnOnFile = Boolean(kycRecord?.ssn_last4)
    if (ssn || confirmSsn || !ssnOnFile) {
      if (!validateSsn(ssn)) {
        setFieldError('ssn', 'Enter your 9-digit Social Security number.')
        return false
      }
      if (digitsOnly(ssn) !== digitsOnly(confirmSsn)) {
        setFieldError(
          'confirmSsn',
          'Social Security numbers do not match.',
        )
        return false
      }
    }
    if (!form.dateOfBirth) {
      setFieldError('dateOfBirth', 'Enter your date of birth.')
      return false
    }
    if (new Date(form.dateOfBirth) >= new Date()) {
      setFieldError(
        'dateOfBirth',
        'Your date of birth must be in the past.',
      )
      return false
    }
    const user = await requireUser()
    if (!user) return false
    setSaving(true)
    setSaveErrorState(undefined)
    try {
      const { data, error } = await supabase
        .from('driver_profiles')
        .update({ date_of_birth: form.dateOfBirth || null })
        .eq('user_id', user.id)
        .select('id')
      if (error) throw error
      if (!data || data.length === 0) {
        throw noRowUpdated('Your date of birth')
      }
      // The SSN screen passed: store the SSN value right now
      // (the remember/draft effects also keep it as the driver
      // types) and remember the screen passed, so a page reload
      // before the Step 3 submit loses nothing.
      if (ssn) rememberLocal(SSN_KEY, user.id, ssn)
      rememberLocal(SSN_ENTERED_KEY, user.id, true)
      setSsnEntered(true)
      return true
    } catch (err) {
      return saveFailed(err, 'Could not save date of birth')
    } finally {
      setSaving(false)
    }
  }

  /** Step 1, Address screen. */
  async function saveAddress(): Promise<boolean> {
    if (!form.addressLine1.trim()) {
      setFieldError('addressLine1', 'Enter your address line 1.')
      return false
    }
    if (!form.city.trim()) {
      setFieldError('city', 'Enter your city.')
      return false
    }
    if (!form.state.trim()) {
      setFieldError('state', 'Select your state.')
      return false
    }
    if (!/^\d{5}(-\d{4})?$/.test(form.postalCode.trim())) {
      setFieldError(
        'postalCode',
        'Enter a valid postal code, for example 60601.',
      )
      return false
    }
    const user = await requireUser()
    if (!user) return false
    setSaving(true)
    setSaveErrorState(undefined)
    try {
      const { data, error } = await supabase
        .from('driver_profiles')
        .update({
          address_line1: form.addressLine1.trim(),
          address_line2: form.addressLine2.trim() || null,
          city: form.city.trim(),
          state: form.state.trim().toUpperCase(),
          postal_code: form.postalCode.trim(),
        })
        .eq('user_id', user.id)
        .select('id')
      if (error) throw error
      if (!data || data.length === 0) throw noRowUpdated('Your address')
      setDriver({ city: form.city.trim() })
      return true
    } catch (err) {
      return saveFailed(err, 'Could not save address')
    } finally {
      setSaving(false)
    }
  }

  /** Step 1, Driver's licence screen. The "State issued" value
   *  is saved with the KYC details (save_kyc_details(), migration
   *  0023) at the Step 3 submit and the Step 4 SUBMIT — until then
   *  it lives in shell state + local storage. */
  async function saveLicence(): Promise<boolean> {
    if (!form.licenceNumber.trim()) {
      setFieldError('licenceNumber', 'Enter your driving licence number.')
      return false
    }
    if (form.licenceNumber.trim() !== licenceConfirm.trim()) {
      setFieldError('licenceConfirm', 'Licence numbers do not match.')
      return false
    }
    if (!form.licenceExpiry) {
      setFieldError('licenceExpiry', 'Enter your licence expiry date.')
      return false
    }
    if (new Date(form.licenceExpiry) <= new Date()) {
      setFieldError(
        'licenceExpiry',
        'Your licence expiry date must be in the future.',
      )
      return false
    }
    const user = await requireUser()
    if (!user) return false
    setSaving(true)
    setSaveErrorState(undefined)
    try {
      const { data, error } = await supabase
        .from('driver_profiles')
        .update({
          licence_number: form.licenceNumber.trim(),
          licence_expiry: form.licenceExpiry || null,
        })
        .eq('user_id', user.id)
        .select('id')
      if (error) throw error
      if (!data || data.length === 0) {
        throw noRowUpdated('Your driving licence')
      }
      return true
    } catch (err) {
      return saveFailed(err, "Could not save driving licence")
    } finally {
      setSaving(false)
    }
  }

  /** Step 1, Payment screen. A missing table (migration 0007
   *  not applied yet) never blocks the application: the step is
   *  skipped and the driver can add the details later from their
   *  Profile. */
  async function savePayment(): Promise<boolean> {
    if (paymentUnavailable) return true
    if (paymentUnchanged()) return true
    const problem = validatePayoutAccount(mergedPaymentInput())
    if (problem) {
      setFieldError('payment', problem)
      return false
    }
    if (!driverId) {
      setSaveErrorState('Your driver record is missing.')
      return false
    }
    setSaving(true)
    setSaveErrorState(undefined)
    try {
      const saved = await savePayoutAccount(driverId, mergedPaymentInput())
      setSavedAccount(saved)
      // Keep the entered numbers in the form like every other
      // stored field — clearing them made saved details look
      // lost (Ann, 2026-12-11).
      setForm((prev) => ({
        ...prev,
        bankName: saved.bank_name,
        accountHolderName: saved.account_holder_name,
        accountNumber: saved.account_number,
        routingNumber: saved.routing_number,
      }))
      return true
    } catch (err) {
      if (isMissingTableError(err)) {
        setPaymentUnavailable(true)
        return true
      }
      return saveFailed(err, 'Could not save payment details')
    } finally {
      setSaving(false)
    }
  }

  /** Step 2, Vehicle screen: upserts the driver's primary
   *  vehicle. */
  async function saveVehicle(): Promise<boolean> {
    if (!form.make.trim()) {
      setFieldError('make', 'Enter your vehicle make.')
      return false
    }
    if (!form.model.trim()) {
      setFieldError('model', 'Enter your vehicle model.')
      return false
    }
    const year = Number(form.year)
    if (!form.year || !Number.isInteger(year) || year < 1990 || year > 2100) {
      setFieldError('year', 'Enter a vehicle year between 1990 and 2100.')
      return false
    }
    if (!form.colour.trim()) {
      setFieldError('colour', 'Enter your vehicle colour.')
      return false
    }
    if (!form.licencePlate.trim()) {
      setFieldError('licencePlate', 'Enter your licence plate.')
      return false
    }
    if (!driverId) {
      setSaveErrorState('Your driver record is missing.')
      return false
    }
    setSaving(true)
    setSaveErrorState(undefined)
    try {
      const vehicle = {
        driver_id: driverId,
        vehicle_type: form.vehicleType,
        make: form.make.trim(),
        model: form.model.trim(),
        year: Number(form.year),
        colour: form.colour.trim(),
        licence_plate: form.licencePlate.trim(),
        is_primary: true,
        is_active: true,
      }
      const { data: existing } = await supabase
        .from('driver_vehicles')
        .select('id')
        .eq('driver_id', driverId)
        .eq('is_primary', true)
        .maybeSingle()
      if (existing) {
        const { data, error } = await supabase
          .from('driver_vehicles')
          .update(vehicle)
          .eq('id', existing.id)
          .select('id')
        if (error) throw error
        if (!data || data.length === 0) throw noRowUpdated('Your vehicle')
      } else {
        const { data, error } = await supabase
          .from('driver_vehicles')
          .insert(vehicle)
          .select('id')
          .single()
        if (error) throw error
        if (!data) throw noRowUpdated('Your vehicle')
      }
      setDriver({ vehicle: form.vehicleType })
      return true
    } catch (err) {
      return saveFailed(err, 'Could not save vehicle')
    } finally {
      setSaving(false)
    }
  }

  /** Step 3 submit: SSN + ID photo + video through submit_kyc(),
   *  then the rebuilt-KYC Step 1 details through
   *  save_kyc_details() (migration 0023). A missing setup
   *  (migration 0017 not applied yet) never blocks the
   *  application. When the review is already pending or approved
   *  and nothing changed, there is nothing to submit. Otherwise
   *  submitKyc() sets the status to pending; the stored SSN
   *  copies are cleared right after the submit — from then on
   *  only the last 4 digits are shown.
   *
   *  The front-of-licence photo is required here, not just the ID
   *  photo: the application summary counts it as a required item,
   *  so submitting Step 3 without it would leave the application
   *  "incomplete" and the access gate would send the driver back
   *  to the hub after the Step 4 SUBMIT instead of the
   *  under-review page.
   *
   *  The details save runs BEFORE the SSN is cleared: when the
   *  RPC is missing (migration 0023 not applied yet) it degrades
   *  to a warning and the submit still succeeds — the values stay
   *  in shell state + local storage. Any other save error
   *  surfaces in saveError and the submit reports failure, with
   *  the SSN still in memory so the driver can retry. */
  async function submitIdentity(): Promise<boolean> {
    if (kycUnavailable) return true
    const alreadySubmitted =
      kycRecord &&
      (kycRecord.status === 'pending' ||
        kycRecord.status === 'approved') &&
      !kycChanged
    if (alreadySubmitted) {
      // Nothing new to submit — but the Step 1 details (comms
      // email, licence state, signature, NDA) may have been
      // edited since the submit, and they only reach the
      // database through save_kyc_details(). Returning here
      // without saving them silently dropped the edit. So save
      // them anyway while the review is still pending. Once
      // approved the RPC refuses edits by design, so that case
      // just returns true.
      if (kycRecord.status === 'pending') {
        try {
          await saveKycDetails({
            commsEmail: commsEmail.trim() || null,
            licenceState: licenceState.trim() || null,
            electronicSignature: signature.trim() || null,
            documentSignatures: null,
            ndaAccepted,
            licenceBackDocumentId: licenceBackPhotoDoc?.id ?? null,
          })
        } catch (err) {
          if (isKycNotAppliedError(err)) {
            // Migration 0023 not applied yet: the details stay
            // in shell state + local storage, same as the main
            // path below.
            console.warn(
              'save_kyc_details not applied yet; KYC details stay unsaved',
              err,
            )
          } else {
            return saveFailed(err, 'Could not save identity details')
          }
        }
      }
      return true
    }
    if (!driverId) {
      setSaveErrorState('Your driver record is missing.')
      return false
    }
    if (!validateSsn(ssn)) {
      setSaveErrorState('Enter your 9-digit Social Security number.')
      return false
    }
    if (!licencePhotoDoc) {
      setSaveErrorState(
        'Upload a photo of the front of your driver\u2019s license first.',
      )
      return false
    }
    if (!idPhotoDoc) {
      setSaveErrorState(
        'Upload a photo of your government-issued ID in the Documents step first.',
      )
      return false
    }
    if (!videoPath) {
      setSaveErrorState('Record or upload your verification video first.')
      return false
    }
    setSaving(true)
    setSaveErrorState(undefined)
    try {
      await submitKyc({
        ssn,
        idDocumentId: idPhotoDoc.id,
        videoPath,
      })
      try {
        await saveKycDetails({
          commsEmail: commsEmail.trim() || null,
          licenceState: licenceState.trim() || null,
          electronicSignature: signature.trim() || null,
          // Step 4 has not been reached yet: leave any stored
          // signatures untouched.
          documentSignatures: null,
          ndaAccepted,
          licenceBackDocumentId: licenceBackPhotoDoc?.id ?? null,
        })
      } catch (err) {
        if (isKycNotAppliedError(err)) {
          // Migration 0023 not applied yet: the details stay in
          // shell state + local storage, and the Step 4 SUBMIT
          // retries the save. The identity submit itself already
          // succeeded — never block it on this.
          console.warn(
            'save_kyc_details not applied yet; KYC details stay unsaved',
            err,
          )
        } else {
          return saveFailed(err, 'Could not save identity details')
        }
      }
      setSsn('')
      setConfirmSsn('')
      setShowSsn(false)
      // The SSN is now on file (ssn_last4), so the stored copies
      // and the "SSN screen passed" flag are no longer needed.
      // Clearing the state also clears the draft copy via the
      // mirror effect.
      setSsnEntered(false)
      forgetSsn()
      forgetSsnEntered()
      forgetVideoPath()
      const updated = await loadKycStatus(driverId)
      setKycRecord(updated)
      if (updated?.video_path) setVideoPath(updated.video_path)
      return true
    } catch (err) {
      if (isKycNotAppliedError(err)) {
        setKycUnavailable(true)
        return true
      }
      return saveFailed(err, 'Could not submit identity verification')
    } finally {
      setSaving(false)
    }
  }

  /** Step 4 SUBMIT: save first, then navigate. The full
   *  document-signature map (every signed document) plus the Step
   *  1 values go through save_kyc_details() (migration 0023),
   *  then a full-page navigation to /driver (NOT a client
   *  navigate — the driver gate loads its summary once on mount,
   *  so a client-side navigate would bounce the driver back here
   *  on the stale summary; see the old Review submit). A full
   *  reload makes the gate load a fresh summary, so the driver
   *  lands on Home with "Your application is under review".
   *
   *  When the RPC is missing (migration 0023 not applied yet)
   *  the driver still navigates on — the signatures stay in shell
   *  state + local storage. Any other save error is shown and
   *  the driver stays on the page, so nothing is silently lost. */
  async function finishApplication(): Promise<void> {
    setSaveErrorState(undefined)
    setSaving(true)
    try {
      await saveKycDetails({
        commsEmail: commsEmail.trim() || null,
        licenceState: licenceState.trim() || null,
        electronicSignature: signature.trim() || null,
        documentSignatures: buildDocumentSignatures(),
        ndaAccepted,
        licenceBackDocumentId: licenceBackPhotoDoc?.id ?? null,
      })
    } catch (err) {
      if (!isKycNotAppliedError(err)) {
        setSaving(false)
        saveFailed(err, 'Could not save your signed documents')
        return
      }
      console.warn(
        'save_kyc_details not applied yet; continuing to Home without saving the signed documents',
        err,
      )
    }
    // The application is submitted — the database is now the
    // source of truth, so the remembered in-progress form and
    // the remembered screens are no longer needed. Clear the
    // database draft too (best-effort; a stale draft would be
    // harmless, but there is no reason to keep it).
    forgetForm()
    forgetSsn()
    forgetSsnEntered()
    forgetLicenceConfirm()
    forgetScreens()
    forgetView()
    forgetDocErrors()
    if (driverId) await saveKycDraft(driverId, null)
    window.location.assign('/driver')
  }

  // ------------------------------------------------------------ documents --

  async function onFile(type: DocumentType, file: File | undefined) {
    if (!file) return
    const user = await getCurrentUser()
    if (!user || !driverId) {
      setDocError((prev) => ({
        ...prev,
        [type]: 'You need to sign in to upload a document.',
      }))
      return
    }
    setUploading((prev) => ({ ...prev, [type]: true }))
    setDocError((prev) => ({ ...prev, [type]: undefined }))
    forgetDocError(user.id, type)
    let stashed = false
    try {
      // Shrink first: a large photo becomes a small JPEG, so
      // both the on-device stash and the upload itself are
      // light and fast. On a low-memory phone, uploading the
      // full-size photo takes long enough for the OS to kill
      // the page mid-upload and the file never lands (the page
      // reloads to a loading screen and the upload is lost) —
      // a small file finishes first. The stash then holds the
      // small file, so if a reload does cut the upload off,
      // load() resumes it straight away. Neither step may hang
      // the upload: both are time-bounded in pendingUploads.ts.
      const ready = await prepareDocumentFile(file)
      stashed = await stashPendingUpload(user.id, driverId, type, ready)
      const { row } = await uploadDriverDocument(
        user.id,
        driverId,
        type,
        ready,
      )
      setDocuments((prev) => {
        const rest = prev.filter((d) => d.document_type !== type)
        return [...rest, row]
      })
      if (stashed) void clearPendingUpload(user.id, driverId, type)
    } catch (err) {
      // A rejected file is permanent — drop the stash so the
      // next load does not retry it. Anything else (network,
      // aborted by a reload) keeps the stash for the resume.
      if (stashed && isPermanentUploadError(err)) {
        void clearPendingUpload(user.id, driverId, type)
      }
      const message =
        err instanceof Error ? err.message : 'Upload failed. Try again.'
      rememberDocError(user.id, type, message)
      setDocError((prev) => ({
        ...prev,
        [type]: message,
      }))
    } finally {
      setUploading((prev) => ({ ...prev, [type]: false }))
    }
  }

  async function viewDocument(doc: DriverDocumentRow) {
    const url = await createDocumentViewUrl(doc.storage_path)
    if (url) window.open(url, '_blank', 'noopener')
  }

  function onVideoReady(path: string) {
    setVideoPath(path)
    if (authUserId) rememberVideoPath(authUserId, path)
  }

  function acceptNda() {
    setNdaAccepted(true)
  }

  function signDocument(key: string) {
    setDocSigned((prev) => ({ ...prev, [key]: true }))
    // First signature time only: a re-sign (or a re-save) must
    // not rewrite when the document was actually signed.
    setDocSignedAt((prev) =>
      prev[key] ? prev : { ...prev, [key]: new Date().toISOString() },
    )
  }

  // ----------------------------------------------------------------- ctx --

  const savedAccountInfo: SavedAccountInfo | null = savedAccount
    ? {
        bank_name: savedAccount.bank_name,
        account_holder_name: savedAccount.account_holder_name,
        account_number: savedAccount.account_number,
      }
    : null

  const ctx: KycCtx = {
    form,
    updateForm,
    commsEmail,
    setCommsEmail,
    ssn,
    setSsn,
    confirmSsn,
    setConfirmSsn,
    showSsn,
    setShowSsn,
    licenceConfirm,
    setLicenceConfirm,
    showLicence,
    setShowLicence,
    licenceState,
    setLicenceState,
    signature,
    setSignature,
    docSigned,
    signDocument,
    ndaAccepted,
    acceptNda,
    documents,
    uploading,
    docError,
    onFile,
    viewDocument,
    videoPath,
    onVideoReady,
    kycStatus,
    kycReviewNote: kycRecord?.review_note ?? null,
    kycSsnLast4: kycRecord?.ssn_last4 ?? '',
    paymentUnavailable,
    kycUnavailable,
    savedAccount: savedAccountInfo,
    saving,
    fieldError,
    setFieldError,
    saveError,
    setSaveError,
    saveName,
    saveSsnDob,
    saveAddress,
    saveLicence,
    savePayment,
    saveVehicle,
    submitIdentity,
    finishApplication,
  }

  // --------------------------------------------------------------- render --

  if (loading) {
    return (
      <div className="kyc">
        <p className="kyc-empty">
          <LoadingScreen size="sm" />
        </p>
      </div>
    )
  }

  if (loadError) {
    return (
      <div className="kyc">
        <p className="kyc-error">{loadError}</p>
        <div className="kyc-actions">
          <button
            type="button"
            className="kyc-btn"
            onClick={() => void load()}
          >
            TRY AGAIN
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="kyc">
      {view === 'hub' && (
        <KycHub
          steps={hubSteps}
          canEditDone={reviewState !== null}
          reviewNote={reviewNote}
          reviewState={reviewState}
          onOpenStep={openStep}
        />
      )}
      {view === 1 && (
        <StepPersonal
          ctx={ctx}
          onExit={exitStep}
          initialScreen={stepScreens[1]}
          onScreenChange={(screen) => reportScreen(1, screen)}
        />
      )}
      {view === 2 && (
        <StepInsurance
          ctx={ctx}
          onExit={exitStep}
          initialScreen={stepScreens[2]}
          onScreenChange={(screen) => reportScreen(2, screen)}
        />
      )}
      {view === 3 && (
        <StepIdentity
          ctx={ctx}
          onExit={exitStep}
          initialScreen={stepScreens[3]}
          onScreenChange={(screen) => reportScreen(3, screen)}
        />
      )}
      {view === 4 && (
        <StepDocuments
          ctx={ctx}
          onExit={exitStep}
          initialScreen={stepScreens[4]}
          onScreenChange={(screen) => reportScreen(4, screen)}
        />
      )}
    </div>
  )
}
