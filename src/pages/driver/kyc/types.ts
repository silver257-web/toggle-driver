// Shared types for the rebuilt KYC hub (2026-12-08). The hub + four
// steps are separate components under src/pages/driver/kyc/; this file
// is the contract they all build against, so one agent's component
// fits the shell (KycApplication.tsx) without guesswork.
//
// Data rules (do not change without the coordinator):
// * No new database migration and no new RPC. Saves go through the
//   existing tables / submit_kyc() RPC exactly as the old form did.
// * NO Persona anywhere: no vendor, no biometric consent, no
//   facial-geometry text. Identity verification is ID photos +
//   selfie video watched by a person, as today.
// * The rebuilt-KYC details (migration 0023) ARE persisted
//   through save_kyc_details(), called at the Step 3 submit and
//   the Step 4 SUBMIT (see submitIdentity() / finishApplication()
//   in KycApplication.tsx): the communications email, the licence
//   "State issued", the electronic signature / document signatures
//   (with when each document was signed) and the NDA acceptance,
//   plus the back-of-licence photo link. local storage is only
//   the pre-submit fallback for values not yet saved.

import type { DocumentType, DriverDocumentRow } from '../../../lib/database.types'
import type { KycStatus } from '../../../lib/kycData'

export type KycStepId = 1 | 2 | 3 | 4

/** The step icon keys, drawn as inline SVGs in KycIcons.tsx. */
export type KycStepIcon = 'id' | 'car' | 'camera' | 'doc'

/** The four hub steps, exact copy from the reference screenshots. */
export const KYC_STEPS: Array<{
  id: KycStepId
  title: string
  desc: string
  icon: KycStepIcon
}> = [
  {
    id: 1,
    title: 'Personal details',
    desc: "We'll use this info for your background screening.",
    icon: 'id',
  },
  {
    id: 2,
    title: 'Auto insurance',
    desc: "We'll verify your auto insurance to check the vehicles you'll use to make deliveries.",
    icon: 'car',
  },
  {
    id: 3,
    title: 'Identity verification',
    desc: "We'll match your ID photos against a selfie to make sure you're you.",
    icon: 'camera',
  },
  {
    id: 4,
    title: 'Documents',
    desc: "We'll ask you to sign a few documents to finalize your sign-up request.",
    icon: 'doc',
  },
]

/** Hub display state for one step. */
export type HubStepState = 'current' | 'done' | 'locked'

/** Every field the old KYC form collected, plus nothing new except
 *  the screenshot-driven additions (commsEmail, licenceState,
 *  signature — see KycCtx). */
export interface KycForm {
  firstName: string
  lastName: string
  phone: string
  dateOfBirth: string
  addressLine1: string
  addressLine2: string
  city: string
  state: string
  postalCode: string
  licenceNumber: string
  licenceExpiry: string
  vehicleType: string
  make: string
  model: string
  year: string
  colour: string
  licencePlate: string
  bankName: string
  accountHolderName: string
  accountNumber: string
  routingNumber: string
}

/** Masked payout account, as loadPayoutAccount() returns it. */
export interface SavedAccountInfo {
  bank_name: string
  account_holder_name: string
  account_number: string
}

/**
 * Everything a step component needs from the shell. The shell
 * (KycApplication.tsx) owns all of this state and all saving;
 * step components only render, validate their own screen, and
 * call the save callbacks.
 */
export interface KycCtx {
  form: KycForm
  updateForm(patch: Partial<KycForm>): void
  /** Optional communications email (Name screen). Persisted
   *  with the KYC details (migration 0023); local storage is
   *  only the pre-submit fallback. */
  commsEmail: string
  setCommsEmail(value: string): void
  /** SSN, stored like every other field (local storage +
   *  database draft) until Step 3 submits it via submit_kyc(),
   *  then the stored copies are cleared. Never logged. */
  ssn: string
  setSsn(value: string): void
  confirmSsn: string
  setConfirmSsn(value: string): void
  showSsn: boolean
  setShowSsn(value: boolean): void
  /** Licence number confirmation (Driver's licence screen). */
  licenceConfirm: string
  setLicenceConfirm(value: string): void
  showLicence: boolean
  setShowLicence(value: boolean): void
  /** Licence "State issued" (Driver's licence screen). Persisted
   *  with the KYC details (migration 0023); local storage is
   *  only the pre-submit fallback. */
  licenceState: string
  setLicenceState(value: string): void
  /** Electronic signature name, typed by the user and rendered in
   *  script. Persisted with the KYC details (migration 0023);
   *  local storage is only the pre-submit fallback. Reused as
   *  the signature on each Step 4 document. */
  signature: string
  setSignature(value: string): void
  /** Step 4 document signatures, keyed by the document key in
   *  src/lib/kycDocuments.ts. Persisted with the KYC details
   *  (migration 0023) as {"signature", "signed_at"} per document;
   *  local storage is only the pre-submit fallback. */
  docSigned: Record<string, boolean>
  signDocument(key: string): void
  /** Step 1 Non-Disclosure agreement accepted. Persisted with
   *  the KYC details (migration 0023); local storage is only
   *  the pre-submit fallback. */
  ndaAccepted: boolean
  acceptNda(): void
  /** Uploaded documents (driver_documents rows). */
  documents: DriverDocumentRow[]
  uploading: Partial<Record<DocumentType, boolean>>
  docError: Partial<Record<DocumentType, string>>
  onFile(type: DocumentType, file: File | undefined): void
  viewDocument(doc: DriverDocumentRow): void
  /** Verification video storage path (kyc-videos bucket). */
  videoPath: string | null
  onVideoReady(path: string): void
  /** Masked KYC record state, from masked_kyc(). */
  kycStatus: KycStatus | null
  kycReviewNote: string | null
  kycSsnLast4: string
  /** Migration-grace flags, same meaning as the old form. */
  paymentUnavailable: boolean
  kycUnavailable: boolean
  savedAccount: SavedAccountInfo | null
  saving: boolean
  /** Per-field validation errors, keyed by field name. */
  fieldError(key: string): string | undefined
  setFieldError(key: string, message?: string): void
  saveError: string | undefined
  setSaveError(message?: string): void
  /** Per-screen saves. Each returns false when its save failed
   *  (the error is already in saveError) — the caller must not
   *  advance then. */
  saveName(): Promise<boolean>
  saveSsnDob(): Promise<boolean>
  saveAddress(): Promise<boolean>
  saveLicence(): Promise<boolean>
  savePayment(): Promise<boolean>
  saveVehicle(): Promise<boolean>
  /** Submit SSN + ID photo + video through submit_kyc(). */
  submitIdentity(): Promise<boolean>
  /** Final submit: save the KYC details first, then full-page
   *  navigation to /driver (NOT a client navigate — the driver
   *  gate loads its summary once on mount, so a client-side
   *  navigate would bounce the driver back here on the stale
   *  summary; see the old Review submit). */
  finishApplication(): Promise<void>
}

/** Props every step component receives. onExit returns to the hub. */
export interface KycStepProps {
  ctx: KycCtx
  onExit(): void
  /**
   * Preview/deep-link only: which sub-screen (or, for Step 4,
   * which document key) to open on first. Production callers
   * omit it and the step opens on its first screen. Values are
   * validated by each component against its own screen list.
   */
  initialScreen?: string
  /**
   * Called whenever the step's sub-screen changes, so the shell
   * can remember where the driver was and reopen the step on
   * that screen after a page reload (a reload otherwise drops
   * the driver back to the step's first screen).
   */
  onScreenChange?(screen: string): void
}

export interface KycHubProps {
  steps: Array<{ id: KycStepId; state: HubStepState }>
  /** True when a review sent the application back (needs info /
   *  rejected): completed steps reopen for editing. Otherwise a
   *  submitted step is locked — it shows Completed and cannot
   *  be edited (Ann, 2026-12-11). Step 4 stays openable until
   *  the final SUBMIT either way. */
  canEditDone: boolean
  /** Shown above the steps when the last review asked for more
   *  information or rejected the application. */
  reviewNote: string | null
  reviewState: 'needs_info' | 'rejected' | null
  onOpenStep(id: KycStepId): void
}
