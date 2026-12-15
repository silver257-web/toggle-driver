// Profile (Stage 4) — the driver's own contact info, documents,
// vehicle info, availability, payment details and password, all on
// live data.
//
// Structure (2026-12-08): a thin data-loading wrapper (the default
// export) + an exported props-driven presentational view
// (ProfileView). The view renders the whole page — header band, all
// section cards, all edit forms — with its form state initialised
// from the passed-in data props. It never calls useDriver, supabase
// or any load* helper itself; data and save callbacks come in
// through props, so the page can also be rendered with mock data.
// The wrapper owns loading / error states, loads the live rows and
// passes the save functions down.
//
// RLS limits, enforced here by only ever sending permitted fields:
// * profiles: first/last name and phone only — never role.
// * driver_profiles: contact and licence details only — never status
//   or approval / rejection / suspension fields.
// * driver_documents: re-upload only (bucket/path/file) — never
//   status or review fields.
// * driver_vehicles / driver_availability: full CRUD on own rows.
// * driver_payout_accounts: the driver's own row only — bank name,
//   account holder, account and routing numbers. The full account
//   number and the routing number are NEVER displayed here: only
//   the bank name and the last 4 digits of the account number are
//   ever shown. Until migration 0007 is applied the table does not
//   exist and this section shows a plain-language notice instead.
// * Password change goes through Supabase Auth (updateUser), not a
//   table.
//
// Design: the screenshot design system (src/styles/portal.css) —
// blue header band (.portal-band) with the avatar + name + zone •
// vehicle • email, royal-blue pill buttons (.portal-pill-btn),
// pale-yellow tags (.portal-tag) for statuses. Restyled
// 2026-12-09 from the real app's profile page
// (files/toggle-app-reference/22-profile-page.jpg): the page is a
// flat white list — no card boxes — with the reference's label/value
// rows (small grey label above, bold dark value below). Page-specific
// layout lives in src/styles/portal-profile.css; portal.css is
// untouched.

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import Field from '../../components/Field'
import StateCityFields from '../../components/StateCityFields'
import { supabase } from '../../lib/supabase'
import {
  createDocumentViewUrl,
  isMissingTableError,
  loadDriverRows,
  loadPayoutAccount,
  maskAccountNumber,
  PAYOUT_SETUP_NOT_APPLIED_NOTICE,
  savePayoutAccount,
  uploadDriverDocument,
  VEHICLE_TYPES,
  type DriverRows,
} from '../../lib/driverProfile'
import {
  addVehicle,
  loadAvailability,
  loadVehicles,
  saveAvailability,
  updateVehicle,
} from '../../lib/driverData'
import {
  isKycAvailable,
  KYC_STATUS_LABEL,
  loadKycStatus,
  type KycRecord,
} from '../../lib/kycData'
import type {
  DocumentType,
  DriverDocumentRow,
  DriverPayoutAccountRow,
  DriverVehicleRow,
} from '../../lib/database.types'
import {
  formatDateOnly,
  friendlyError,
  isoToLocalInput,
  localInputToIso,
} from '../../lib/format'
import { useDriver } from '../../state/driver'
import LoadingScreen from '../../components/LoadingScreen'
import '../../styles/portal-profile.css'

const DOCUMENT_FIELDS: Array<{ type: DocumentType; label: string }> = [
  { type: 'drivers_licence', label: 'Driving licence' },
  { type: 'vehicle_registration', label: 'Vehicle registration' },
  { type: 'vehicle_insurance', label: 'Vehicle insurance' },
  { type: 'proof_of_address', label: 'Proof of address' },
]

const DOCUMENT_STATUS_LABEL: Record<string, string> = {
  pending: 'Pending review',
  under_review: 'Under review',
  approved: 'Approved',
  rejected: 'Rejected',
  expired: 'Expired',
}

export interface AccountForm {
  firstName: string
  lastName: string
  phone: string
}

export interface DetailsForm {
  dateOfBirth: string
  addressLine1: string
  addressLine2: string
  city: string
  state: string
  postalCode: string
  licenceNumber: string
  licenceExpiry: string
}

export interface VehicleForm {
  vehicleType: string
  make: string
  model: string
  year: string
  colour: string
  licencePlate: string
  isPrimary: boolean
}

export interface PaymentForm {
  bankName: string
  accountHolderName: string
  accountNumber: string
  routingNumber: string
}

export interface AvailabilityForm {
  availableFrom: string
  availableUntil: string
  serviceArea: string
}

const EMPTY_VEHICLE: VehicleForm = {
  vehicleType: 'Sedan',
  make: '',
  model: '',
  year: '',
  colour: '',
  licencePlate: '',
  isPrimary: false,
}

function vehicleToForm(v: DriverVehicleRow): VehicleForm {
  return {
    vehicleType: v.vehicle_type,
    make: v.make ?? '',
    model: v.model ?? '',
    year: v.year ? String(v.year) : '',
    colour: v.colour ?? '',
    licencePlate: v.licence_plate ?? '',
    isPrimary: v.is_primary,
  }
}

/** Everything ProfileView needs to render, initialised from the
 *  live rows by the wrapper. Form state in the view starts from
 *  these values; lists (vehicles, documents) are read live from
 *  props so a wrapper reload after a save re-renders them. */
export interface ProfileInitialData {
  /** Header: display name, email, zone (read-only, from sign-up
   *  metadata), primary vehicle type, driver_profiles.status. */
  driver: {
    name: string
    email: string
    zone: string
    vehicle: string
    status: string
    /** Signed URL for the profile picture (migration 0025), or
     *  null — the header then shows the first initial. */
    profilePictureUrl: string | null
  }
  account: AccountForm
  details: DetailsForm
  vehicles: DriverVehicleRow[]
  documents: DriverDocumentRow[]
  availability: AvailabilityForm
  payment: {
    bankName: string
    accountHolderName: string
    savedAccount: DriverPayoutAccountRow | null
    paymentUnavailable: boolean
  }
  /** Identity verification status line only (migration 0017).
   *  loaded is false when the setup has not been applied yet, in
   *  which case no line is shown. */
  kyc: {
    loaded: boolean
    record: KycRecord | null
  }
}

export interface ProfileViewProps {
  initial: ProfileInitialData
  /** Online toggle — owned by the driver context (Home's TOGGLE NOW
   *  reads the same value), so it is a controlled prop. */
  online: boolean
  onOnlineChange: (online: boolean) => void
  /** Save callbacks — implemented by the wrapper against the live
   *  data layer. Each throws on failure (the view shows the error);
   *  onSavePayment resolves with the saved row so the view can
   *  clear the account / routing fields it never shows back. */
  onSaveAccount: (account: AccountForm) => Promise<void>
  onSaveDetails: (details: DetailsForm) => Promise<void>
  onSaveVehicle: (
    vehicle: VehicleForm,
    editingId: string | 'new',
  ) => Promise<void>
  onMakePrimary: (vehicle: DriverVehicleRow) => Promise<void>
  onUploadDocument: (type: DocumentType, file: File) => Promise<void>
  onViewDocument: (doc: DriverDocumentRow) => Promise<void>
  onSavePayment: (payment: PaymentForm) => Promise<DriverPayoutAccountRow>
  onSaveAvailability: (
    input: AvailabilityForm & { isOnline: boolean },
  ) => Promise<void>
  onChangePassword: (newPassword: string) => Promise<void>
  onLogOut: () => void
}

/**
 * The whole Profile page, props-driven: header band, every section
 * card and every edit form. No data loading here — form state is
 * initialised from `initial` and every save goes through a prop
 * callback. The section layout:
 * - Contact details / Address and licence / Payment details /
 *   Availability / Password: inline form in the card, same fields,
 *   same validation and same save button as before.
 * - Vehicles: one card listing the driver's vehicles (Edit / Make
 *   primary per row, Primary tag) + Add a vehicle opening the same
 *   inline add/edit form in the card.
 * - Documents: one card, one row per document type with its review
 *   status tag, View link and Choose/Replace file upload.
 * - Log out: full-width button at the bottom.
 */
export function ProfileView({
  initial,
  online,
  onOnlineChange,
  onSaveAccount,
  onSaveDetails,
  onSaveVehicle,
  onMakePrimary,
  onUploadDocument,
  onViewDocument,
  onSavePayment,
  onSaveAvailability,
  onChangePassword,
  onLogOut,
}: ProfileViewProps) {
  const { driver, kyc } = initial
  const vehicles = initial.vehicles
  const documents = initial.documents
  const savedAccount = initial.payment.savedAccount
  const paymentUnavailable = initial.payment.paymentUnavailable

  const [account, setAccount] = useState<AccountForm>(initial.account)
  const [details, setDetails] = useState<DetailsForm>(initial.details)
  const [saving, setSaving] = useState('')
  const [saveError, setSaveError] = useState('')

  const [editingVehicleId, setEditingVehicleId] = useState<string | 'new' | null>(null)
  const [vehicleForm, setVehicleForm] = useState<VehicleForm>(EMPTY_VEHICLE)
  const [vehicleError, setVehicleError] = useState('')

  const [uploading, setUploading] = useState<Partial<Record<DocumentType, boolean>>>({})
  const [docError, setDocError] = useState<Partial<Record<DocumentType, string>>>({})

  const [availableFrom, setAvailableFrom] = useState(
    initial.availability.availableFrom,
  )
  const [availableUntil, setAvailableUntil] = useState(
    initial.availability.availableUntil,
  )
  const [serviceArea, setServiceArea] = useState(
    initial.availability.serviceArea,
  )

  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [passwordMessage, setPasswordMessage] = useState('')
  const [passwordError, setPasswordError] = useState('')

  // Payment details (KYC bank account for payouts). The full
  // account / routing numbers are never displayed — only the bank
  // name and the last 4 digits of the account number.
  const [payment, setPayment] = useState<PaymentForm>({
    bankName: initial.payment.bankName,
    accountHolderName: initial.payment.accountHolderName,
    accountNumber: '',
    routingNumber: '',
  })
  const [paymentMessage, setPaymentMessage] = useState('')
  const [paymentError, setPaymentError] = useState('')

  async function saveAccount(e: FormEvent) {
    e.preventDefault()
    setSaving('account')
    setSaveError('')
    try {
      await onSaveAccount({
        firstName: account.firstName.trim(),
        lastName: account.lastName.trim(),
        phone: account.phone.trim(),
      })
    } catch (err) {
      setSaveError(friendlyError(err, 'Could not save your contact details.'))
    } finally {
      setSaving('')
    }
  }

  async function saveDetails(e: FormEvent) {
    e.preventDefault()
    setSaving('details')
    setSaveError('')
    try {
      await onSaveDetails({
        ...details,
        addressLine1: details.addressLine1.trim(),
        addressLine2: details.addressLine2.trim(),
        city: details.city.trim(),
        state: details.state.trim().toUpperCase(),
        postalCode: details.postalCode.trim(),
        licenceNumber: details.licenceNumber.trim(),
      })
    } catch (err) {
      setSaveError(friendlyError(err, 'Could not save your details.'))
    } finally {
      setSaving('')
    }
  }

  function startEditVehicle(vehicle: DriverVehicleRow | null) {
    if (vehicle) {
      setEditingVehicleId(vehicle.id)
      setVehicleForm(vehicleToForm(vehicle))
    } else {
      setEditingVehicleId('new')
      setVehicleForm({ ...EMPTY_VEHICLE, isPrimary: vehicles.length === 0 })
    }
    setVehicleError('')
  }

  async function saveVehicle(e: FormEvent) {
    e.preventDefault()
    if (!editingVehicleId) return
    const year = Number(vehicleForm.year)
    if (
      !vehicleForm.make.trim() ||
      !vehicleForm.model.trim() ||
      !Number.isInteger(year) ||
      year < 1990 ||
      year > 2100 ||
      !vehicleForm.colour.trim() ||
      !vehicleForm.licencePlate.trim()
    ) {
      setVehicleError(
        'Fill in make, model, a year between 1990 and 2100, colour and licence plate.',
      )
      return
    }
    setSaving('vehicle')
    setVehicleError('')
    try {
      await onSaveVehicle(
        {
          ...vehicleForm,
          make: vehicleForm.make.trim(),
          model: vehicleForm.model.trim(),
          colour: vehicleForm.colour.trim(),
          licencePlate: vehicleForm.licencePlate.trim(),
        },
        editingVehicleId,
      )
      setEditingVehicleId(null)
      setVehicleForm(EMPTY_VEHICLE)
    } catch (err) {
      setVehicleError(friendlyError(err, 'Could not save the vehicle.'))
    } finally {
      setSaving('')
    }
  }

  async function onDocumentFile(type: DocumentType, file: File | undefined) {
    if (!file) return
    setUploading((prev) => ({ ...prev, [type]: true }))
    setDocError((prev) => ({ ...prev, [type]: undefined }))
    try {
      await onUploadDocument(type, file)
    } catch (err) {
      setDocError((prev) => ({
        ...prev,
        [type]: friendlyError(err, 'Upload failed. Try again.'),
      }))
    } finally {
      setUploading((prev) => ({ ...prev, [type]: false }))
    }
  }

  async function savePayment(e: FormEvent) {
    e.preventDefault()
    setSaving('payment')
    setPaymentError('')
    setPaymentMessage('')
    try {
      // Blank account / routing numbers keep the saved ones — they
      // are never shown back, so the driver only enters them when
      // changing them.
      const saved = await onSavePayment({
        bankName: payment.bankName.trim() || savedAccount?.bank_name || '',
        accountHolderName:
          payment.accountHolderName.trim() ||
          savedAccount?.account_holder_name ||
          '',
        accountNumber:
          payment.accountNumber || savedAccount?.account_number || '',
        routingNumber:
          payment.routingNumber || savedAccount?.routing_number || '',
      })
      setPayment({
        bankName: saved.bank_name,
        accountHolderName: saved.account_holder_name,
        accountNumber: '',
        routingNumber: '',
      })
      setPaymentMessage('Payment details saved.')
    } catch (err) {
      if (isMissingTableError(err)) {
        setPaymentError(PAYOUT_SETUP_NOT_APPLIED_NOTICE)
      } else {
        setPaymentError(
          friendlyError(err, 'Could not save your payment details.'),
        )
      }
    } finally {
      setSaving('')
    }
  }

  async function saveAvailabilityForm(e: FormEvent) {
    e.preventDefault()
    setSaving('availability')
    setSaveError('')
    try {
      await onSaveAvailability({
        isOnline: online,
        availableFrom,
        availableUntil,
        serviceArea: serviceArea.trim(),
      })
    } catch (err) {
      setSaveError(friendlyError(err, 'Could not save your availability.'))
    } finally {
      setSaving('')
    }
  }

  async function changePassword(e: FormEvent) {
    e.preventDefault()
    setPasswordError('')
    setPasswordMessage('')
    if (newPassword.length < 6) {
      setPasswordError('Your new password must be at least 6 characters.')
      return
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('The two passwords do not match.')
      return
    }
    try {
      await onChangePassword(newPassword)
      setNewPassword('')
      setConfirmPassword('')
      setPasswordMessage('Password changed.')
    } catch (err) {
      setPasswordError(
        friendlyError(err, 'Could not change your password. Try again.'),
      )
    }
  }

  const setAcc =
    (key: keyof AccountForm) =>
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setAccount((prev) => ({ ...prev, [key]: e.target.value }))
    }
  const setDet =
    (key: keyof DetailsForm) =>
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const value =
        key === 'state' ? e.target.value.toUpperCase() : e.target.value
      setDetails((prev) => ({ ...prev, [key]: value }))
    }
  const setVeh =
    (key: keyof VehicleForm) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      const value =
        key === 'isPrimary'
          ? (e.target as HTMLInputElement).checked
          : e.target.value
      setVehicleForm((prev) => ({ ...prev, [key]: value }))
    }
  const setPay =
    (key: keyof PaymentForm) =>
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const value =
        key === 'accountNumber' || key === 'routingNumber'
          ? e.target.value.replace(/\D/g, '')
          : e.target.value
      setPayment((prev) => ({ ...prev, [key]: value }))
    }

  return (
    <section className="portal-profile">
      <div className="portal-band portal-profile-band">
        <div className="portal-profile-avatar">
          {driver.profilePictureUrl ? (
            <img src={driver.profilePictureUrl} alt="" />
          ) : (
            (driver.name || 'D')[0]
          )}
        </div>
        <strong className="portal-profile-name">
          {driver.name || 'Driver'}
        </strong>
        <p className="portal-profile-meta">
          {driver.zone || 'Riverside'} • {driver.vehicle || 'Sedan'} •{' '}
          {driver.email || '—'}
        </p>
        <p className="portal-profile-tags">
          <span className="portal-tag">{driver.status}</span>
          {kyc.loaded && (
            <span className="portal-tag">
              Identity verification:{' '}
              {kyc.record ? KYC_STATUS_LABEL[kyc.record.status] : 'Not submitted'}
            </span>
          )}
        </p>
      </div>

      {saveError && <p className="error">{saveError}</p>}

      <section className="portal-profile-section">
        <h2 className="portal-profile-title">Contact details</h2>
        <div className="portal-profile-kv">
          <span>Email</span>
          <strong>{driver.email || '—'}</strong>
        </div>
        <p className="offer-meta">
          Email changes are handled through your login settings.
        </p>
        <form onSubmit={saveAccount}>
          <Field label="First name" value={account.firstName} onChange={setAcc('firstName')} />
          <Field label="Last name" value={account.lastName} onChange={setAcc('lastName')} />
          <Field label="Mobile phone" type="tel" value={account.phone} onChange={setAcc('phone')} />
          <button type="submit" className="portal-pill-btn" disabled={saving === 'account'}>
            {saving === 'account' ? 'Saving…' : 'Save contact details'}
          </button>
        </form>
      </section>

      <section className="portal-profile-section">
        <h2 className="portal-profile-title">Address and licence</h2>
        <form onSubmit={saveDetails}>
          <Field label="Date of birth" type="date" value={details.dateOfBirth} onChange={setDet('dateOfBirth')} />
          <Field label="Address line 1" value={details.addressLine1} onChange={setDet('addressLine1')} />
          <Field label="Address line 2" value={details.addressLine2} onChange={setDet('addressLine2')} />
          <StateCityFields
            idPrefix="profile"
            state={details.state}
            city={details.city}
            onStateChange={(value) =>
              setDetails((prev) => ({ ...prev, state: value }))
            }
            onCityChange={(value) =>
              setDetails((prev) => ({ ...prev, city: value }))
            }
          />
          <Field label="Postal code" value={details.postalCode} onChange={setDet('postalCode')} />
          <Field label="Driving licence number" value={details.licenceNumber} onChange={setDet('licenceNumber')} />
          <Field label="Licence expiry date" type="date" value={details.licenceExpiry} onChange={setDet('licenceExpiry')} />
          <button type="submit" className="portal-pill-btn" disabled={saving === 'details'}>
            {saving === 'details' ? 'Saving…' : 'Save address and licence'}
          </button>
        </form>
      </section>

      <section className="portal-profile-section">
        <h2 className="portal-profile-title">Payment details</h2>
        {paymentUnavailable ? (
          <p className="empty">{PAYOUT_SETUP_NOT_APPLIED_NOTICE}</p>
        ) : (
          <form onSubmit={savePayment}>
            <p className="offer-meta">
              The bank account your payouts are sent to. Payment method:
              bank transfer. Only your bank name and the last 4 digits of
              your account number are ever shown — your full account
              number and routing number are never displayed.
            </p>
            {savedAccount && (
              <div className="portal-profile-kv">
                <span>Bank account</span>
                <strong>
                  {savedAccount.bank_name}{' '}
                  {maskAccountNumber(savedAccount.account_number)}
                </strong>
              </div>
            )}
            <Field label="Bank name" value={payment.bankName} onChange={setPay('bankName')} />
            <Field label="Account holder name" value={payment.accountHolderName} onChange={setPay('accountHolderName')} />
            <Field
              label={
                savedAccount
                  ? 'Account number (leave blank to keep the saved account)'
                  : 'Account number'
              }
              placeholder={
                savedAccount
                  ? maskAccountNumber(savedAccount.account_number)
                  : 'Your account number'
              }
              inputMode="numeric"
              value={payment.accountNumber}
              onChange={setPay('accountNumber')}
            />
            <Field
              label={
                savedAccount
                  ? 'Routing number (leave blank to keep the saved routing number)'
                  : 'Routing number'
              }
              placeholder="9-digit routing number"
              inputMode="numeric"
              maxLength={9}
              value={payment.routingNumber}
              onChange={setPay('routingNumber')}
            />
            {paymentError && <p className="error">{paymentError}</p>}
            {paymentMessage && <p className="status-approved">{paymentMessage}</p>}
            <button type="submit" className="portal-pill-btn" disabled={saving === 'payment'}>
              {saving === 'payment' ? 'Saving…' : 'Save payment details'}
            </button>
          </form>
        )}
      </section>

      <section className="portal-profile-section">
        <h2 className="portal-profile-title">Vehicles</h2>
        {vehicles.length === 0 && (
          <p className="empty">No vehicle added yet.</p>
        )}
        {vehicles.map((v) => (
          <article className="portal-profile-vehicle" key={v.id}>
            <div className="portal-profile-vehicle-top">
              <span>
                {v.year ?? ''} {v.make ?? ''} {v.model ?? ''} ({v.vehicle_type})
              </span>
              {v.is_primary && <span className="portal-tag">Primary</span>}
            </div>
            <p className="offer-meta">
              {v.colour ?? '—'} • Plate {v.licence_plate ?? '—'}
            </p>
            <div className="portal-profile-actions">
              <button
                type="button"
                className="link"
                onClick={() => startEditVehicle(v)}
              >
                Edit
              </button>
              {!v.is_primary && (
                <button
                  type="button"
                  className="link"
                  onClick={() => void onMakePrimary(v)}
                >
                  Make primary
                </button>
              )}
            </div>
          </article>
        ))}
        {editingVehicleId === null && (
          <button
            type="button"
            className="link"
            onClick={() => startEditVehicle(null)}
          >
            Add a vehicle
          </button>
        )}
        {editingVehicleId !== null && (
          <form onSubmit={saveVehicle} className="portal-profile-vehicle-form">
            <h3>{editingVehicleId === 'new' ? 'Add a vehicle' : 'Edit vehicle'}</h3>
            <label className="field">
              <span>Vehicle type</span>
              <select value={vehicleForm.vehicleType} onChange={setVeh('vehicleType')}>
                {VEHICLE_TYPES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            <Field label="Make" value={vehicleForm.make} onChange={setVeh('make')} />
            <Field label="Model" value={vehicleForm.model} onChange={setVeh('model')} />
            <Field label="Year" type="number" min={1990} max={2100} value={vehicleForm.year} onChange={setVeh('year')} />
            <Field label="Colour" value={vehicleForm.colour} onChange={setVeh('colour')} />
            <Field label="Licence plate" value={vehicleForm.licencePlate} onChange={setVeh('licencePlate')} />
            <label className="agree">
              <input
                type="checkbox"
                checked={vehicleForm.isPrimary}
                onChange={setVeh('isPrimary')}
              />
              Primary vehicle
            </label>
            {vehicleError && <p className="error">{vehicleError}</p>}
            <div className="onboarding-actions">
              <button
                type="button"
                className="link"
                onClick={() => {
                  setEditingVehicleId(null)
                  setVehicleForm(EMPTY_VEHICLE)
                }}
              >
                Cancel
              </button>
              <button type="submit" className="portal-pill-btn" disabled={saving === 'vehicle'}>
                {saving === 'vehicle' ? 'Saving…' : 'Save vehicle'}
              </button>
            </div>
          </form>
        )}
      </section>

      <section className="portal-profile-section">
        <h2 className="portal-profile-title">Documents</h2>
        {DOCUMENT_FIELDS.map(({ type, label }) => {
          const doc = documents.find((d) => d.document_type === type)
          return (
            <div key={type} className="doc-row">
              <span className="doc-label">{label}</span>
              {doc ? (
                <>
                  <p className="doc-file">
                    {doc.file_name ?? 'Uploaded file'}{' '}
                    <span className="portal-tag">
                      {DOCUMENT_STATUS_LABEL[doc.status] ?? doc.status}
                    </span>
                    {doc.expires_at
                      ? ` • Expires ${formatDateOnly(doc.expires_at)}`
                      : ''}
                    {doc.review_note ? ` • ${doc.review_note}` : ''}
                  </p>
                  <p className="doc-file">
                    <button
                      type="button"
                      className="link"
                      onClick={() => void onViewDocument(doc)}
                    >
                      View
                    </button>
                  </p>
                </>
              ) : (
                <p className="doc-file empty">No file uploaded yet.</p>
              )}
              <label className="file-input-label">
                {uploading[type] ? 'Uploading…' : doc ? 'Replace file' : 'Choose file'}
                <input
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                  disabled={uploading[type]}
                  onChange={(e) => {
                    void onDocumentFile(type, e.target.files?.[0])
                    e.target.value = ''
                  }}
                />
              </label>
              {docError[type] && <p className="error">{docError[type]}</p>}
            </div>
          )
        })}
        <p className="fine-print">
          Upload a PDF, JPEG or PNG file, up to 10 MB. Re-uploading a
          document replaces the file; its review status is set by the
          operations team and cannot be changed here.
        </p>
      </section>

      <section className="portal-profile-section">
        <h2 className="portal-profile-title">Availability</h2>
        <form onSubmit={saveAvailabilityForm}>
          <label className="agree">
            <input
              type="checkbox"
              checked={online}
              onChange={(e) => onOnlineChange(e.target.checked)}
            />
            Online — available to be offered work (same as TOGGLE NOW)
          </label>
          <Field
            label="Available from"
            type="datetime-local"
            value={availableFrom}
            onChange={(e) => setAvailableFrom(e.target.value)}
          />
          <Field
            label="Available until"
            type="datetime-local"
            value={availableUntil}
            onChange={(e) => setAvailableUntil(e.target.value)}
          />
          <Field
            label="Service area"
            placeholder="For example: Riverside and nearby areas"
            value={serviceArea}
            onChange={(e) => setServiceArea(e.target.value)}
          />
          <p className="field-hint">
            Availability only tells dispatch when you are free to be
            offered work. It never triggers automatic assignment —
            assignments are made manually by dispatch.
          </p>
          <button
            type="submit"
            className="portal-pill-btn"
            disabled={saving === 'availability'}
          >
            {saving === 'availability' ? 'Saving…' : 'Save availability'}
          </button>
        </form>
      </section>

      <section className="portal-profile-section">
        <h2 className="portal-profile-title">Password</h2>
        <form onSubmit={changePassword}>
          <Field
            label="New password"
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
          />
          <Field
            label="Confirm new password"
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
          />
          {passwordError && <p className="error">{passwordError}</p>}
          {passwordMessage && <p className="status-approved">{passwordMessage}</p>}
          <button type="submit" className="portal-pill-btn" disabled={!newPassword || !confirmPassword}>
            Change password
          </button>
        </form>
      </section>

      <button
        type="button"
        className="portal-profile-logout"
        onClick={onLogOut}
      >
        Log out
      </button>
    </section>
  )
}

export default function Profile() {
  const { driver, setDriver, userId, driverId, flash, signOut, online, setOnline } =
    useDriver()
  const navigate = useNavigate()

  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [rows, setRows] = useState<DriverRows | null>(null)
  const [vehicles, setVehicles] = useState<DriverVehicleRow[]>([])
  const [documents, setDocuments] = useState<DriverDocumentRow[]>([])

  const [account, setAccount] = useState<AccountForm>({
    firstName: '',
    lastName: '',
    phone: '',
  })
  const [details, setDetails] = useState<DetailsForm>({
    dateOfBirth: '',
    addressLine1: '',
    addressLine2: '',
    city: '',
    state: '',
    postalCode: '',
    licenceNumber: '',
    licenceExpiry: '',
  })

  const [availableFrom, setAvailableFrom] = useState('')
  const [availableUntil, setAvailableUntil] = useState('')
  const [serviceArea, setServiceArea] = useState('')

  // Payment details (KYC bank account for payouts). The full
  // account / routing numbers are never displayed — only the bank
  // name and the last 4 digits of the account number.
  const [savedAccount, setSavedAccount] =
    useState<DriverPayoutAccountRow | null>(null)
  const [paymentUnavailable, setPaymentUnavailable] = useState(false)

  // Identity verification status line only (migration 0017). The
  // full record lives on the application page; the profile shows
  // just the status. kycLoaded is true once the setup check has
  // run — when the setup is not applied yet, no line is shown.
  const [kyc, setKyc] = useState<KycRecord | null>(null)
  const [kycLoaded, setKycLoaded] = useState(false)

  const load = useCallback(async () => {
    if (!userId || !driverId) return
    setLoading(true)
    setLoadError('')
    try {
      const [loadedRows, loadedVehicles, availability] = await Promise.all([
        loadDriverRows(userId),
        loadVehicles(driverId),
        loadAvailability(driverId),
      ])
      setRows(loadedRows)
      setDocuments(loadedRows.documents)
      setVehicles(loadedVehicles)
      setAccount({
        firstName: loadedRows.profile?.first_name ?? '',
        lastName: loadedRows.profile?.last_name ?? '',
        phone: loadedRows.profile?.phone ?? '',
      })
      const d = loadedRows.driverProfile
      setDetails({
        dateOfBirth: d?.date_of_birth ?? '',
        addressLine1: d?.address_line1 ?? '',
        addressLine2: d?.address_line2 ?? '',
        city: d?.city ?? '',
        state: d?.state ?? '',
        postalCode: d?.postal_code ?? '',
        licenceNumber: d?.licence_number ?? '',
        licenceExpiry: d?.licence_expiry ?? '',
      })
      setAvailableFrom(isoToLocalInput(availability?.available_from))
      setAvailableUntil(isoToLocalInput(availability?.available_until))
      setServiceArea(availability?.service_area ?? '')
      // Payment details: pre-fill bank name and account holder
      // only — the account and routing numbers are never shown
      // back. A missing table (migration 0007 not applied yet) is
      // a notice, not a load failure.
      try {
        const account = await loadPayoutAccount(driverId)
        setSavedAccount(account)
      } catch (err) {
        if (isMissingTableError(err)) {
          setPaymentUnavailable(true)
        } else {
          throw err
        }
      }
      // Identity verification status line: a missing setup
      // (migration 0017 not applied yet) simply hides the line.
      // Any load failure here never blocks the profile.
      try {
        if (await isKycAvailable(driverId)) {
          setKyc(await loadKycStatus(driverId))
          setKycLoaded(true)
        }
      } catch {
        // No KYC line; the profile still loads.
      }
    } catch (err) {
      setLoadError(
        friendlyError(err, 'Could not load your profile. Try again.'),
      )
    } finally {
      setLoading(false)
    }
  }, [userId, driverId])

  useEffect(() => {
    void load()
  }, [load])

  async function handleSaveAccount(accountForm: AccountForm) {
    if (!userId) return
    const { error } = await supabase
      .from('profiles')
      .update({
        first_name: accountForm.firstName,
        last_name: accountForm.lastName,
        phone: accountForm.phone,
      })
      .eq('id', userId)
    if (error) throw error
    setDriver({
      firstName: accountForm.firstName,
      lastName: accountForm.lastName,
      phone: accountForm.phone,
    })
    setAccount(accountForm)
    flash('Contact details saved.')
  }

  async function handleSaveDetails(detailsForm: DetailsForm) {
    if (!userId) return
    const { error } = await supabase
      .from('driver_profiles')
      .update({
        date_of_birth: detailsForm.dateOfBirth || null,
        address_line1: detailsForm.addressLine1,
        address_line2: detailsForm.addressLine2 || null,
        city: detailsForm.city,
        state: detailsForm.state.toUpperCase() || null,
        postal_code: detailsForm.postalCode,
        licence_number: detailsForm.licenceNumber,
        licence_expiry: detailsForm.licenceExpiry || null,
      })
      .eq('user_id', userId)
    if (error) throw error
    setDriver({ city: detailsForm.city })
    setDetails(detailsForm)
    flash('Address and licence details saved.')
  }

  async function handleSaveVehicle(
    vehicleForm: VehicleForm,
    editingId: string | 'new',
  ) {
    if (!driverId) return
    const year = Number(vehicleForm.year)
    const input = {
      vehicle_type: vehicleForm.vehicleType,
      make: vehicleForm.make,
      model: vehicleForm.model,
      year,
      colour: vehicleForm.colour,
      licence_plate: vehicleForm.licencePlate,
      is_primary: vehicleForm.isPrimary,
    }
    if (editingId === 'new') {
      await addVehicle(driverId, input)
    } else {
      await updateVehicle(editingId, driverId, {
        ...input,
        is_active: true,
      })
    }
    flash('Vehicle saved.')
    await load()
  }

  async function handleMakePrimary(vehicle: DriverVehicleRow) {
    if (!driverId) return
    try {
      await updateVehicle(vehicle.id, driverId, {
        vehicle_type: vehicle.vehicle_type,
        make: vehicle.make ?? '',
        model: vehicle.model ?? '',
        year: vehicle.year ?? 2000,
        colour: vehicle.colour ?? '',
        licence_plate: vehicle.licence_plate ?? '',
        is_primary: true,
        is_active: true,
      })
      flash('Primary vehicle updated.')
      await load()
    } catch (err) {
      flash(friendlyError(err, 'Could not update the primary vehicle.'))
    }
  }

  async function handleUploadDocument(type: DocumentType, file: File) {
    if (!userId || !driverId) return
    const { row } = await uploadDriverDocument(userId, driverId, type, file)
    setDocuments((prev) => {
      const rest = prev.filter((d) => d.document_type !== type)
      return [...rest, row]
    })
    flash('Document uploaded.')
  }

  async function handleViewDocument(doc: DriverDocumentRow) {
    const url = await createDocumentViewUrl(doc.storage_path)
    if (url) window.open(url, '_blank', 'noopener')
  }

  async function handleSavePayment(
    payment: PaymentForm,
  ): Promise<DriverPayoutAccountRow> {
    if (!driverId || paymentUnavailable) {
      throw new Error('Payment details can’t be saved yet.')
    }
    try {
      const saved = await savePayoutAccount(driverId, {
        bankName: payment.bankName,
        accountHolderName: payment.accountHolderName,
        accountNumber: payment.accountNumber,
        routingNumber: payment.routingNumber,
      })
      setSavedAccount(saved)
      flash('Payment details saved.')
      return saved
    } catch (err) {
      if (isMissingTableError(err)) {
        setPaymentUnavailable(true)
      }
      throw err
    }
  }

  async function handleSaveAvailability(
    input: AvailabilityForm & { isOnline: boolean },
  ) {
    if (!driverId) return
    await saveAvailability(driverId, {
      is_online: input.isOnline,
      available_from: localInputToIso(input.availableFrom),
      available_until: localInputToIso(input.availableUntil),
      service_area: input.serviceArea || null,
    })
    flash('Availability saved.')
  }

  async function handleChangePassword(newPassword: string) {
    const { error } = await supabase.auth.updateUser({
      password: newPassword,
    })
    if (error) throw error
  }

  const logOut = () => {
    void signOut()
    navigate('/login')
  }

  if (loading) {
    return (
      <section className="portal-profile">
        <p className="empty">
          <LoadingScreen size="sm" />
        </p>
      </section>
    )
  }

  if (loadError || !rows) {
    return (
      <section className="portal-profile">
        <section className="portal-profile-section">
          <h2 className="portal-profile-title">Profile</h2>
          <p className="error">{loadError || 'Could not load your profile.'}</p>
          <button
            type="button"
            className="portal-pill-btn"
            onClick={() => void load()}
          >
            Try again
          </button>
        </section>
      </section>
    )
  }

  const initial: ProfileInitialData = {
    driver: {
      name: driver.name,
      email: driver.email,
      zone: driver.zone,
      vehicle: driver.vehicle,
      status: rows.driverProfile?.status ?? 'pending',
      profilePictureUrl: driver.profilePictureUrl ?? null,
    },
    account,
    details,
    vehicles,
    documents,
    availability: {
      availableFrom,
      availableUntil,
      serviceArea,
    },
    payment: {
      bankName: savedAccount?.bank_name ?? '',
      accountHolderName: savedAccount?.account_holder_name ?? '',
      savedAccount,
      paymentUnavailable,
    },
    kyc: { loaded: kycLoaded, record: kyc },
  }

  return (
    <ProfileView
      initial={initial}
      online={online}
      onOnlineChange={setOnline}
      onSaveAccount={handleSaveAccount}
      onSaveDetails={handleSaveDetails}
      onSaveVehicle={handleSaveVehicle}
      onMakePrimary={handleMakePrimary}
      onUploadDocument={handleUploadDocument}
      onViewDocument={handleViewDocument}
      onSavePayment={handleSavePayment}
      onSaveAvailability={handleSaveAvailability}
      onChangePassword={handleChangePassword}
      onLogOut={logOut}
    />
  )
}
