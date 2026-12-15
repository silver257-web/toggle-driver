// Step 1 — Personal details (KYC rebuild, 2026-12-08).
// Seven sub-screens in order: name, ssn, address, licence,
// payment, signature, nda. Copy is exact from the contract;
// Spanish labels are translated (SIGUIENTE -> NEXT,
// ENVIAR -> SUBMIT, ACEPTAR -> ACCEPT, Ciudad -> City,
// Estado -> State).
//
// Additions vs the screenshots (per the contract): the Mobile
// phone field on the Name screen (kept from the old form so
// nothing is dropped) and the optional Proof of address upload
// row on the Address screen. The Payment screen is not in the
// screenshots at all — it collects the old form's bank fields.
//
// Each screen validates, then calls its ctx save callback; the
// screen only advances when the save returns true. The SSN
// itself is never saved here — it stays in ctx memory until
// Step 3 submits it via submit_kyc().

import { useEffect, useState } from 'react'
import type { KycStepProps } from './types'
import { KycIcon } from './KycIcons'
import StateCityFields, {
  US_STATES,
} from '../../../components/StateCityFields'
import { formatSsnInput, validateSsn } from '../../../lib/kycData'
import { maskAccountNumber } from '../../../lib/driverProfile'
import type { DocumentType } from '../../../lib/database.types'
import PhotoCapture, { hasInPageCamera, snapOnlyUploads } from './PhotoCapture'

const SCREENS = [
  'name',
  'ssn',
  'address',
  'licence',
  'payment',
  'signature',
  'nda',
] as const

type Screen = (typeof SCREENS)[number]

function digitsOnly(value: string): string {
  return value.replace(/\D/g, '')
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}

export default function StepPersonal({
  ctx,
  onExit,
  initialScreen,
  onScreenChange,
}: KycStepProps) {
  const initialIndex = SCREENS.indexOf(initialScreen as Screen)
  const [screenIndex, setScreenIndex] = useState(
    initialIndex >= 0 ? initialIndex : 0,
  )
  const [declineNote, setDeclineNote] = useState(false)
  const [capturingType, setCapturingType] = useState<DocumentType | null>(
    null,
  )
  const screen: Screen = SCREENS[screenIndex]
  const { form } = ctx

  // Tell the shell which screen the driver is on, so it can
  // reopen the step here after a page reload.
  useEffect(() => {
    onScreenChange?.(screen)
  }, [screen])

  function advance() {
    setScreenIndex((prev) => Math.min(prev + 1, SCREENS.length - 1))
    setDeclineNote(false)
    ctx.setSaveError(undefined)
    window.scrollTo(0, 0)
  }

  function goBack() {
    if (screenIndex === 0) {
      onExit()
      return
    }
    setScreenIndex((prev) => prev - 1)
    setDeclineNote(false)
    ctx.setSaveError(undefined)
    window.scrollTo(0, 0)
  }

  function paymentUnchanged(): boolean {
    return (
      ctx.savedAccount !== null &&
      !form.accountNumber &&
      !form.routingNumber &&
      form.bankName.trim() === ctx.savedAccount.bank_name &&
      form.accountHolderName.trim() ===
        ctx.savedAccount.account_holder_name
    )
  }

  // The merged payment input lives in the shell's savePayment(),
  // which holds the full saved row (including the routing number
  // — ctx.savedAccount is the masked SavedAccountInfo and does
  // not carry it). The screen-level check below mirrors
  // validatePayoutAccount(): a saved account's routing number
  // was already validated when it was saved, so a blank routing
  // field is only a problem when no account is saved yet, or
  // when the driver typed a new (invalid) one.
  function validatePayment(): boolean {
    if (ctx.paymentUnavailable) return true
    if (paymentUnchanged()) return true
    const bankName =
      form.bankName.trim() || ctx.savedAccount?.bank_name || ''
    if (!bankName) {
      ctx.setFieldError('payment', 'Enter your bank name.')
      return false
    }
    const holder =
      form.accountHolderName.trim() ||
      ctx.savedAccount?.account_holder_name ||
      ''
    if (!holder) {
      ctx.setFieldError('payment', 'Enter the account holder name.')
      return false
    }
    const accountDigits = (
      form.accountNumber ||
      ctx.savedAccount?.account_number ||
      ''
    ).replace(/\D/g, '')
    if (accountDigits.length < 4 || accountDigits.length > 17) {
      ctx.setFieldError(
        'payment',
        'Enter a valid account number (4 to 17 digits).',
      )
      return false
    }
    const routingDigits = form.routingNumber.replace(/\D/g, '')
    if (
      (!ctx.savedAccount || routingDigits) &&
      !/^\d{9}$/.test(routingDigits)
    ) {
      ctx.setFieldError(
        'payment',
        'Enter the 9-digit routing number for your bank.',
      )
      return false
    }
    return true
  }

  // ---------------------------------------------------------- validation --

  function validateName(): boolean {
    let ok = true
    if (!form.firstName.trim()) {
      ctx.setFieldError('firstName', 'Enter your first name.')
      ok = false
    }
    if (!form.lastName.trim()) {
      ctx.setFieldError('lastName', 'Enter your last name.')
      ok = false
    }
    if (digitsOnly(form.phone).length < 7) {
      ctx.setFieldError('phone', 'Enter a valid mobile phone number.')
      ok = false
    }
    if (ctx.commsEmail.trim() && !isEmail(ctx.commsEmail.trim())) {
      ctx.setFieldError('commsEmail', 'Enter a valid email address.')
      ok = false
    }
    return ok
  }

  function validateSsnDob(): boolean {
    let ok = true
    // The SSN may be left blank when one is already on file
    // (submitted in Step 3) — it only needs re-entering to change
    // it. Otherwise a 9-digit SSN and a matching confirmation
    // are required.
    const ssnOnFile = ctx.kycSsnLast4.trim().length > 0
    if (ctx.ssn || ctx.confirmSsn || !ssnOnFile) {
      if (!validateSsn(ctx.ssn)) {
        ctx.setFieldError('ssn', 'Enter your 9-digit Social Security number.')
        ok = false
      } else if (
        digitsOnly(ctx.ssn) !== digitsOnly(ctx.confirmSsn)
      ) {
        ctx.setFieldError(
          'confirmSsn',
          'Social Security numbers do not match.',
        )
        ok = false
      }
    }
    if (!form.dateOfBirth) {
      ctx.setFieldError('dateOfBirth', 'Enter your date of birth.')
      ok = false
    } else if (new Date(form.dateOfBirth) >= new Date()) {
      ctx.setFieldError(
        'dateOfBirth',
        'Your date of birth must be in the past.',
      )
      ok = false
    }
    return ok
  }

  function validateAddress(): boolean {
    let ok = true
    if (!form.addressLine1.trim()) {
      ctx.setFieldError('addressLine1', 'Enter your address line 1.')
      ok = false
    }
    if (!form.city.trim()) {
      ctx.setFieldError('city', 'Enter your city.')
      ok = false
    }
    if (!form.state.trim()) {
      ctx.setFieldError('state', 'Select your state.')
      ok = false
    }
    if (!/^\d{5}(-\d{4})?$/.test(form.postalCode.trim())) {
      ctx.setFieldError(
        'postalCode',
        'Enter a valid postal code, for example 60601.',
      )
      ok = false
    }
    return ok
  }

  function validateLicence(): boolean {
    let ok = true
    if (!form.licenceNumber.trim()) {
      ctx.setFieldError(
        'licenceNumber',
        'Enter your driving licence number.',
      )
      ok = false
    } else if (
      form.licenceNumber.trim() !== ctx.licenceConfirm.trim()
    ) {
      ctx.setFieldError(
        'licenceConfirm',
        'Licence numbers do not match.',
      )
      ok = false
    }
    if (!form.licenceExpiry) {
      ctx.setFieldError('licenceExpiry', 'Enter your licence expiry date.')
      ok = false
    } else if (new Date(form.licenceExpiry) <= new Date()) {
      ctx.setFieldError(
        'licenceExpiry',
        'Your licence expiry date must be in the future.',
      )
      ok = false
    }
    return ok
  }

  async function next(step: () => Promise<boolean>) {
    if (ctx.saving) return
    const ok = await step()
    if (ok) advance()
  }

  // ------------------------------------------------------------ upload row --

  function uploadRow(type: DocumentType, label: string, accept?: string) {
    const doc = ctx.documents.find((d) => d.document_type === type)
    // Android: snap-only (the system picker gets the tab killed
    // on low-memory phones). iPhone/desktop: upload or snap.
    const snapOnly = snapOnlyUploads()
    const canSnap = hasInPageCamera()
    return (
      <div className="kyc-field">
        <p className="kyc-hint">{label}</p>
        {doc ? (
          <p className="kyc-file-note">
            {doc.file_name ?? 'Uploaded file'}{' '}
            <button
              type="button"
              className="link"
              onClick={() => void ctx.viewDocument(doc)}
            >
              View
            </button>
          </p>
        ) : (
          <p className="kyc-file-note">No file uploaded yet.</p>
        )}
        {!snapOnly && (
          <label className="kyc-upload">
            <span className="kyc-upload-plus">+</span>
            <span>
              {ctx.uploading[type]
                ? 'Uploading…'
                : doc
                  ? 'Replace file'
                  : 'Upload'}
            </span>
            <input
              type="file"
              accept={
                accept ??
                '.pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png'
              }
              disabled={ctx.uploading[type]}
              hidden
              onChange={(e) => {
                void ctx.onFile(type, e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </label>
        )}
        {canSnap && (
          <button
            type="button"
            className="kyc-btn-grey"
            style={{ marginTop: snapOnly ? 0 : 12 }}
            disabled={ctx.uploading[type]}
            onClick={() => setCapturingType(type)}
          >
            {ctx.uploading[type]
              ? 'Uploading…'
              : doc
                ? 'Retake photo'
                : 'Take photo'}
          </button>
        )}
        {capturingType === type && (
          <PhotoCapture
            title={label}
            onCapture={(file) => {
              setCapturingType(null)
              void ctx.onFile(type, file)
            }}
            onCancel={() => setCapturingType(null)}
          />
        )}
        {ctx.docError[type] && (
          <p className="kyc-error">{ctx.docError[type]}</p>
        )}
      </div>
    )
  }

  // -------------------------------------------------------------- render --

  return (
    <div className="kyc-screen">
      <button
        type="button"
        className="kyc-back"
        onClick={goBack}
        aria-label={screenIndex === 0 ? 'Back to sign up' : 'Back'}
      >
        <KycIcon name="back" />
      </button>

      <div className="kyc-progress" aria-hidden="true">
        {SCREENS.map((_, i) => (
          <span key={i} className={i < screenIndex ? 'on' : ''} />
        ))}
      </div>

      {screen === 'name' && (
        <>
          <div className="kyc-screen-icon">
            <KycIcon name="id" />
          </div>
          <h2 className="kyc-screen-title">Name</h2>
          <p className="kyc-screen-desc">
            We&apos;ll use this for your background screening, so your
            legal first name and last name need to match your Social
            Security card and ID.
          </p>
          <div className="kyc-field">
            <input
              type="text"
              className="kyc-input"
              placeholder="Legal first name"
              aria-label="Legal first name"
              autoComplete="given-name"
              value={form.firstName}
              onChange={(e) => {
                ctx.updateForm({ firstName: e.target.value })
                ctx.setFieldError('firstName', undefined)
              }}
            />
            {ctx.fieldError('firstName') && (
              <p className="kyc-error">{ctx.fieldError('firstName')}</p>
            )}
          </div>
          <div className="kyc-field">
            <input
              type="text"
              className="kyc-input"
              placeholder="Legal last name"
              aria-label="Legal last name"
              autoComplete="family-name"
              value={form.lastName}
              onChange={(e) => {
                ctx.updateForm({ lastName: e.target.value })
                ctx.setFieldError('lastName', undefined)
              }}
            />
            {ctx.fieldError('lastName') && (
              <p className="kyc-error">{ctx.fieldError('lastName')}</p>
            )}
          </div>
          <div className="kyc-field">
            <input
              type="email"
              className="kyc-input"
              placeholder="Communications Email (optional)"
              aria-label="Communications Email (optional)"
              autoComplete="email"
              value={ctx.commsEmail}
              onChange={(e) => {
                ctx.setCommsEmail(e.target.value)
                ctx.setFieldError('commsEmail', undefined)
              }}
            />
            {ctx.fieldError('commsEmail') && (
              <p className="kyc-error">{ctx.fieldError('commsEmail')}</p>
            )}
            <p className="kyc-hint">
              This is where we&apos;ll send any Toggle Driver emails. If
              you don&apos;t add one, we&apos;ll use the email you signed
              up with.
            </p>
          </div>
          <div className="kyc-field">
            <input
              type="tel"
              className="kyc-input"
              placeholder="Mobile phone"
              aria-label="Mobile phone"
              autoComplete="tel"
              value={form.phone}
              onChange={(e) => {
                ctx.updateForm({ phone: e.target.value })
                ctx.setFieldError('phone', undefined)
              }}
            />
            {ctx.fieldError('phone') && (
              <p className="kyc-error">{ctx.fieldError('phone')}</p>
            )}
          </div>
          {ctx.saveError && <p className="kyc-error">{ctx.saveError}</p>}
          <div className="kyc-actions">
            <button
              type="button"
              className="kyc-btn"
              disabled={ctx.saving}
              onClick={() =>
                void next(async () => {
                  if (!validateName()) return false
                  return ctx.saveName()
                })
              }
            >
              {ctx.saving ? 'Saving…' : 'NEXT'}
            </button>
          </div>
        </>
      )}

      {screen === 'ssn' && (
        <>
          <div className="kyc-screen-icon">
            <KycIcon name="id" />
          </div>
          <h2 className="kyc-screen-title">
            Social Security number and date of birth
          </h2>
          <p className="kyc-screen-desc">
            We&apos;ll use this for your background screening.
          </p>
          {ctx.kycSsnLast4 && (
            <p className="kyc-hint">
              Social Security number on file: •••-••-
              {ctx.kycSsnLast4.replace(/\D/g, '').slice(-4)}. Enter it
              again below only if you need to change it.
            </p>
          )}
          <div className="kyc-field">
            <div className="kyc-input-wrap">
              <input
                type={ctx.showSsn ? 'text' : 'password'}
                className="kyc-input"
                placeholder="Social Security number"
                aria-label="Social Security number"
                inputMode="numeric"
                maxLength={11}
                autoComplete="off"
                value={ctx.ssn}
                onChange={(e) => {
                  ctx.setSsn(formatSsnInput(e.target.value))
                  ctx.setFieldError('ssn', undefined)
                }}
              />
              <button
                type="button"
                className="kyc-input-icon"
                aria-label={
                  ctx.showSsn
                    ? 'Hide Social Security number'
                    : 'Show Social Security number'
                }
                onClick={() => ctx.setShowSsn(!ctx.showSsn)}
              >
                <KycIcon name={ctx.showSsn ? 'eyeOff' : 'eye'} />
              </button>
            </div>
            {ctx.fieldError('ssn') && (
              <p className="kyc-error">{ctx.fieldError('ssn')}</p>
            )}
          </div>
          <div className="kyc-field">
            <div className="kyc-input-wrap">
              <input
                type={ctx.showSsn ? 'text' : 'password'}
                className="kyc-input"
                placeholder="Confirm Social Security number"
                aria-label="Confirm Social Security number"
                inputMode="numeric"
                maxLength={11}
                autoComplete="off"
                value={ctx.confirmSsn}
                onChange={(e) => {
                  ctx.setConfirmSsn(formatSsnInput(e.target.value))
                  ctx.setFieldError('confirmSsn', undefined)
                }}
              />
              <button
                type="button"
                className="kyc-input-icon"
                aria-label={
                  ctx.showSsn
                    ? 'Hide Social Security number'
                    : 'Show Social Security number'
                }
                onClick={() => ctx.setShowSsn(!ctx.showSsn)}
              >
                <KycIcon name={ctx.showSsn ? 'eyeOff' : 'eye'} />
              </button>
            </div>
            {ctx.fieldError('confirmSsn') && (
              <p className="kyc-error">{ctx.fieldError('confirmSsn')}</p>
            )}
          </div>
          <div className="kyc-field">
            <input
              type="date"
              className="kyc-input"
              aria-label="Date of birth (MM/DD/YYYY)"
              value={form.dateOfBirth}
              onChange={(e) => {
                ctx.updateForm({ dateOfBirth: e.target.value })
                ctx.setFieldError('dateOfBirth', undefined)
              }}
            />
            {ctx.fieldError('dateOfBirth') && (
              <p className="kyc-error">{ctx.fieldError('dateOfBirth')}</p>
            )}
          </div>
          {ctx.saveError && <p className="kyc-error">{ctx.saveError}</p>}
          <div className="kyc-actions">
            <button
              type="button"
              className="kyc-btn"
              disabled={ctx.saving}
              onClick={() =>
                void next(async () => {
                  if (!validateSsnDob()) return false
                  return ctx.saveSsnDob()
                })
              }
            >
              {ctx.saving ? 'Saving…' : 'NEXT'}
            </button>
          </div>
        </>
      )}

      {screen === 'address' && (
        <>
          <div className="kyc-screen-icon">
            <KycIcon name="address" />
          </div>
          <h2 className="kyc-screen-title">Address</h2>
          <p className="kyc-screen-desc">
            We&apos;ll use this address for your background screening
            and for mailing any Toggle Driver paperwork. It&apos;s also
            used for tax purposes. Please note that we can&apos;t accept
            P.O. boxes.
          </p>
          <div className="kyc-field">
            <input
              type="text"
              className="kyc-input"
              placeholder="Street address 1"
              aria-label="Street address 1"
              autoComplete="address-line1"
              value={form.addressLine1}
              onChange={(e) => {
                ctx.updateForm({ addressLine1: e.target.value })
                ctx.setFieldError('addressLine1', undefined)
              }}
            />
            {ctx.fieldError('addressLine1') && (
              <p className="kyc-error">{ctx.fieldError('addressLine1')}</p>
            )}
          </div>
          <div className="kyc-field">
            <input
              type="text"
              className="kyc-input"
              placeholder="Street address 2"
              aria-label="Street address 2"
              autoComplete="address-line2"
              value={form.addressLine2}
              onChange={(e) => {
                ctx.updateForm({ addressLine2: e.target.value })
                ctx.setFieldError('addressLine2', undefined)
              }}
            />
          </div>
          {/* City before State, matching the reference Address
              screen — StateCityFields renders State first, so the
              wrapper reorders them with flex (see kyc.css). */}
          <div className="kyc-city-state">
            <StateCityFields
              idPrefix="kyc-address"
              stateLabel="State"
              cityLabel="City"
              cityPlaceholder="City"
              state={form.state}
              city={form.city}
            onStateChange={(value) => {
              ctx.updateForm({ state: value })
              ctx.setFieldError('state', undefined)
            }}
            onCityChange={(value) => {
              ctx.updateForm({ city: value })
              ctx.setFieldError('city', undefined)
            }}
            />
          </div>
          {ctx.fieldError('city') && (
            <p className="kyc-error">{ctx.fieldError('city')}</p>
          )}
          {ctx.fieldError('state') && (
            <p className="kyc-error">{ctx.fieldError('state')}</p>
          )}
          <div className="kyc-field">
            <input
              type="text"
              className="kyc-input"
              placeholder="Zipcode"
              aria-label="Zipcode"
              inputMode="numeric"
              autoComplete="postal-code"
              value={form.postalCode}
              onChange={(e) => {
                ctx.updateForm({ postalCode: e.target.value })
                ctx.setFieldError('postalCode', undefined)
              }}
            />
            {ctx.fieldError('postalCode') && (
              <p className="kyc-error">{ctx.fieldError('postalCode')}</p>
            )}
          </div>
          {uploadRow('proof_of_address', 'Proof of address (optional)')}
          {ctx.saveError && <p className="kyc-error">{ctx.saveError}</p>}
          <div className="kyc-actions">
            <button
              type="button"
              className="kyc-btn"
              disabled={ctx.saving}
              onClick={() =>
                void next(async () => {
                  if (!validateAddress()) return false
                  return ctx.saveAddress()
                })
              }
            >
              {ctx.saving ? 'Saving…' : 'NEXT'}
            </button>
          </div>
        </>
      )}

      {screen === 'licence' && (
        <>
          <div className="kyc-screen-icon">
            <KycIcon name="id" />
          </div>
          <h2 className="kyc-screen-title">Driver&apos;s license</h2>
          <p className="kyc-screen-desc">
            We&apos;ll use this for your background screening, but if
            your license isn&apos;t a REAL ID, we&apos;ll also need to
            verify your Social Security card.
          </p>
          <div className="kyc-field">
            <select
              className="kyc-select"
              aria-label="State issued"
              value={ctx.licenceState}
              onChange={(e) => ctx.setLicenceState(e.target.value)}
            >
              <option value="">State issued</option>
              {US_STATES.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div className="kyc-field">
            <div className="kyc-input-wrap">
              <input
                type={ctx.showLicence ? 'text' : 'password'}
                className="kyc-input"
                placeholder="License number"
                aria-label="License number"
                autoComplete="off"
                value={form.licenceNumber}
                onChange={(e) => {
                  ctx.updateForm({ licenceNumber: e.target.value })
                  ctx.setFieldError('licenceNumber', undefined)
                }}
              />
              <button
                type="button"
                className="kyc-input-icon"
                aria-label={
                  ctx.showLicence
                    ? 'Hide license number'
                    : 'Show license number'
                }
                onClick={() => ctx.setShowLicence(!ctx.showLicence)}
              >
                <KycIcon name={ctx.showLicence ? 'eyeOff' : 'eye'} />
              </button>
            </div>
            {ctx.fieldError('licenceNumber') && (
              <p className="kyc-error">{ctx.fieldError('licenceNumber')}</p>
            )}
          </div>
          <div className="kyc-field">
            <div className="kyc-input-wrap">
              <input
                type={ctx.showLicence ? 'text' : 'password'}
                className="kyc-input"
                placeholder="Confirm License number"
                aria-label="Confirm License number"
                autoComplete="off"
                value={ctx.licenceConfirm}
                onChange={(e) => {
                  ctx.setLicenceConfirm(e.target.value)
                  ctx.setFieldError('licenceConfirm', undefined)
                }}
              />
              <button
                type="button"
                className="kyc-input-icon"
                aria-label={
                  ctx.showLicence
                    ? 'Hide license number'
                    : 'Show license number'
                }
                onClick={() => ctx.setShowLicence(!ctx.showLicence)}
              >
                <KycIcon name={ctx.showLicence ? 'eyeOff' : 'eye'} />
              </button>
            </div>
            {ctx.fieldError('licenceConfirm') && (
              <p className="kyc-error">{ctx.fieldError('licenceConfirm')}</p>
            )}
          </div>
          <div className="kyc-field">
            <input
              type="date"
              className="kyc-input"
              aria-label="Expiration date (MM/DD/YYYY)"
              value={form.licenceExpiry}
              onChange={(e) => {
                ctx.updateForm({ licenceExpiry: e.target.value })
                ctx.setFieldError('licenceExpiry', undefined)
              }}
            />
            {ctx.fieldError('licenceExpiry') && (
              <p className="kyc-error">{ctx.fieldError('licenceExpiry')}</p>
            )}
          </div>
          {ctx.saveError && <p className="kyc-error">{ctx.saveError}</p>}
          <div className="kyc-actions">
            <button
              type="button"
              className="kyc-btn"
              disabled={ctx.saving}
              onClick={() =>
                void next(async () => {
                  if (!validateLicence()) return false
                  return ctx.saveLicence()
                })
              }
            >
              {ctx.saving ? 'Saving…' : 'NEXT'}
            </button>
          </div>
        </>
      )}

      {screen === 'payment' && (
        <>
          <div className="kyc-screen-icon">
            <KycIcon name="doc" />
          </div>
          <h2 className="kyc-screen-title">Payment details</h2>
          <p className="kyc-screen-desc">
            Enter the bank account your payouts will be sent to. This is
            needed before your first payout — it is saved with your
            application and you can change it later from your Profile.
            Only the bank name and the last 4 digits of your account
            number are ever shown back to anyone.
          </p>
          {ctx.paymentUnavailable ? (
            <p className="kyc-empty">
              Payment details can&apos;t be saved yet — the payout setup
              hasn&apos;t been applied. You can still submit your
              application and add them later from your Profile.
            </p>
          ) : (
            <>
              <div className="kyc-field">
                <input
                  type="text"
                  className="kyc-input"
                  placeholder="Bank name"
                  aria-label="Bank name"
                  autoComplete="organization"
                  value={form.bankName}
                  onChange={(e) => {
                    ctx.updateForm({ bankName: e.target.value })
                    ctx.setFieldError('payment', undefined)
                  }}
                />
              </div>
              <div className="kyc-field">
                <input
                  type="text"
                  className="kyc-input"
                  placeholder="Account holder name"
                  aria-label="Account holder name"
                  autoComplete="name"
                  value={form.accountHolderName}
                  onChange={(e) => {
                    ctx.updateForm({ accountHolderName: e.target.value })
                    ctx.setFieldError('payment', undefined)
                  }}
                />
              </div>
              <div className="kyc-field">
                <input
                  type="text"
                  className="kyc-input"
                  placeholder={
                    ctx.savedAccount
                      ? maskAccountNumber(ctx.savedAccount.account_number)
                      : 'Account number'
                  }
                  aria-label={
                    ctx.savedAccount
                      ? 'Account number (leave blank to keep the saved account)'
                      : 'Account number'
                  }
                  inputMode="numeric"
                  autoComplete="off"
                  value={form.accountNumber}
                  onChange={(e) => {
                    ctx.updateForm({
                      accountNumber: e.target.value.replace(/\D/g, ''),
                    })
                    ctx.setFieldError('payment', undefined)
                  }}
                />
              </div>
              <div className="kyc-field">
                <input
                  type="text"
                  className="kyc-input"
                  placeholder="Routing number"
                  aria-label={
                    ctx.savedAccount
                      ? 'Routing number (leave blank to keep the saved routing number)'
                      : 'Routing number'
                  }
                  inputMode="numeric"
                  maxLength={9}
                  autoComplete="off"
                  value={form.routingNumber}
                  onChange={(e) => {
                    ctx.updateForm({
                      routingNumber: e.target.value.replace(/\D/g, ''),
                    })
                    ctx.setFieldError('payment', undefined)
                  }}
                />
              </div>
              {ctx.fieldError('payment') && (
                <p className="kyc-error">{ctx.fieldError('payment')}</p>
              )}
              <p className="kyc-hint">
                Payment method: bank transfer (the only payment method
                for now). Your full account and routing numbers are never
                shown to anyone.
              </p>
            </>
          )}
          {ctx.saveError && <p className="kyc-error">{ctx.saveError}</p>}
          <div className="kyc-actions">
            <button
              type="button"
              className="kyc-btn"
              disabled={ctx.saving}
              onClick={() =>
                void next(async () => {
                  if (!validatePayment()) return false
                  return ctx.savePayment()
                })
              }
            >
              {ctx.saving ? 'Saving…' : 'NEXT'}
            </button>
          </div>
        </>
      )}

      {screen === 'signature' && (
        <>
          <div className="kyc-screen-icon">
            <KycIcon name="pen" />
          </div>
          <h2 className="kyc-screen-title">Your electronic signature</h2>
          <p className="kyc-screen-desc">
            By signing your name below and clicking SUBMIT, you agree to
            do the following:
          </p>
          <ul className="kyc-bullets">
            <li>Adopt the signature below as your electronic signature.</li>
            <li>
              Acknowledge your electronic signature as legally binding.
            </li>
            <li>
              Sign each document with your electronic signature in the
              sign-up process.
            </li>
          </ul>
          <div className="kyc-field">
            <input
              type="text"
              className="kyc-input kyc-sig-box"
              placeholder="Type your full legal name"
              aria-label="Type your full legal name"
              autoComplete="name"
              value={ctx.signature}
              onChange={(e) => {
                ctx.setSignature(e.target.value)
                ctx.setFieldError('signature', undefined)
              }}
            />
            {ctx.fieldError('signature') && (
              <p className="kyc-error">{ctx.fieldError('signature')}</p>
            )}
          </div>
          <div className="kyc-actions">
            <button
              type="button"
              className="kyc-btn"
              disabled={ctx.saving}
              onClick={() => {
                if (!ctx.signature.trim()) {
                  ctx.setFieldError(
                    'signature',
                    'Type your full legal name to sign.',
                  )
                  return
                }
                advance()
              }}
            >
              SUBMIT
            </button>
          </div>
        </>
      )}

      {screen === 'nda' && (
        <>
          <div className="kyc-screen-icon">
            <KycIcon name="doc" />
          </div>
          <h2 className="kyc-screen-title">
            Non-Disclosure and Dispute Resolution Agreement
          </h2>
          <p className="kyc-doc-text">
            <u>BE ENFORCED BY THE PARTIES</u>; that I affirmatively agree
            to be bound by the terms of this Agreement; and that I am
            legally competent to enter into this Agreement.
          </p>
          {declineNote && (
            <p className="kyc-error" role="note">
              This agreement is required to continue your application.
            </p>
          )}
          <div className="kyc-actions-row">
            <button
              type="button"
              className="kyc-btn-grey"
              onClick={() => setDeclineNote(true)}
            >
              DECLINE
            </button>
            <button
              type="button"
              className="kyc-btn"
              onClick={() => {
                ctx.acceptNda()
                onExit()
              }}
            >
              ACCEPT
            </button>
          </div>
        </>
      )}
    </div>
  )
}
