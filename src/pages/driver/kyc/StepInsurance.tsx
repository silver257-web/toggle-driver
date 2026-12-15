// Step 2 — Auto insurance (KYC rebuild, 2026-12-08).
// Two sub-screens: vehicle, then insurance. Copy matches the
// reference screenshots; Spanish labels are translated
// (ENVIAR -> SUBMIT).
//
// Additions vs the screenshots (per the rebuild contract): the
// "Your vehicle" screen is new — the old form's vehicle fields
// still have to be collected somewhere — and the optional
// "Vehicle registration" upload row sits on it. The insurance
// upload maps to the existing 'vehicle_insurance' document type
// and enforces the 4 MB limit client-side, before ctx.onFile is
// called (the backend allows up to 10 MB, so the check lives
// here, for this upload only).
//
// Icons come from the shared KycIcons.tsx (shell agent).

import { useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import type { KycCtx, KycStepProps } from './types'
import type { DocumentType } from '../../../lib/database.types'
import { VEHICLE_TYPES } from '../../../lib/driverProfile'
import { KycIcon } from './KycIcons'
import PhotoCapture, { hasInPageCamera, snapOnlyUploads } from './PhotoCapture'

/** The 4 MB limit from the insurance screenshot, for this upload only. */
const MAX_INSURANCE_BYTES = 4 * 1024 * 1024

const INSURANCE_ACCEPT =
  '.pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png'

const ID_PHOTO_ACCEPT = '.jpg,.jpeg,.png,image/jpeg,image/png'

const viewLinkStyle: CSSProperties = {
  background: 'none',
  border: 'none',
  padding: 0,
  color: '#35316e',
  textDecoration: 'underline',
  cursor: 'pointer',
  fontSize: 'inherit',
  fontFamily: 'inherit',
}

function ProgressBar({ total, filled }: { total: number; filled: number }) {
  return (
    <div className="kyc-progress" aria-label={`Screen ${filled} of ${total}`}>
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={i < filled ? 'on' : undefined} />
      ))}
    </div>
  )
}

/**
 * One document upload row: label, file name + View link when
 * uploaded, Choose / Replace file button, and any upload error.
 * A checkFile hook can block a file client-side before ctx.onFile
 * is called (used for the insurance 4 MB limit).
 */
function DocUploadRow({
  ctx,
  type,
  label,
  accept,
  hint,
  checkFile,
}: {
  ctx: KycCtx
  type: DocumentType
  label?: string
  accept?: string
  hint?: string
  checkFile?: (file: File) => string | null
}) {
  const doc = ctx.documents.find((d) => d.document_type === type)
  const uploading = Boolean(ctx.uploading[type])
  const [localError, setLocalError] = useState('')
  const [capturing, setCapturing] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)
  // Android: snap-only (the system picker gets the tab killed on
  // low-memory phones). iPhone/desktop: upload or snap.
  const snapOnly = snapOnlyUploads()
  const canSnap = hasInPageCamera()

  function onPick(file: File | undefined) {
    if (!file) return
    if (checkFile) {
      const problem = checkFile(file)
      if (problem) {
        setLocalError(problem)
        return
      }
    }
    setLocalError('')
    ctx.onFile(type, file)
  }

  function onCapture(file: File) {
    setCapturing(false)
    // Snapped photos skip checkFile: the upload pipeline shrinks
    // them before sending, so a picked-file size limit (insurance
    // 4 MB) must not block a full-size camera snap.
    setLocalError('')
    ctx.onFile(type, file)
  }

  return (
    <div className="kyc-doc-row">
      {label && <span className="kyc-doc-name">{label}</span>}
      {hint && <p className="kyc-hint">{hint}</p>}
      {doc ? (
        <p>
          {doc.file_name ?? 'Uploaded file'}{' '}
          <button
            type="button"
            style={viewLinkStyle}
            onClick={() => ctx.viewDocument(doc)}
          >
            View
          </button>
        </p>
      ) : (
        <p className="kyc-empty">No file uploaded yet.</p>
      )}
      <input
        ref={inputRef}
        type="file"
        accept={accept ?? INSURANCE_ACCEPT}
        hidden
        disabled={uploading}
        onChange={(e) => {
          onPick(e.target.files?.[0])
          e.target.value = ''
        }}
      />
      <div className="kyc-upload-actions">
        {!snapOnly && (
          <button
            type="button"
            className="kyc-btn-grey"
            disabled={uploading || ctx.saving}
            onClick={() => inputRef.current?.click()}
          >
            {uploading ? 'Uploading…' : doc ? 'Replace file' : 'Choose file'}
          </button>
        )}
        {canSnap && (
          <button
            type="button"
            className="kyc-btn-grey"
            disabled={uploading || ctx.saving}
            onClick={() => setCapturing(true)}
          >
            {uploading
              ? 'Uploading…'
              : doc
                ? 'Retake photo'
                : 'Take photo'}
          </button>
        )}
      </div>
      {capturing && (
        <PhotoCapture
          title={label ?? 'Take a photo'}
          onCapture={onCapture}
          onCancel={() => setCapturing(false)}
        />
      )}
      {localError && <p className="kyc-error">{localError}</p>}
      {ctx.docError[type] && (
        <p className="kyc-error">{ctx.docError[type]}</p>
      )}
    </div>
  )
}

type InsuranceScreen = 'vehicle' | 'insurance'

export default function StepInsurance({
  ctx,
  onExit,
  initialScreen,
  onScreenChange,
}: KycStepProps) {
  const [screen, setScreen] = useState<InsuranceScreen>(
    initialScreen === 'insurance' ? 'insurance' : 'vehicle',
  )
  const [sizeError, setSizeError] = useState('')
  const [capturingInsurance, setCapturingInsurance] = useState(false)
  const snapOnly = snapOnlyUploads()
  const canSnap = hasInPageCamera()

  // Tell the shell which screen the driver is on, so it can
  // reopen the step here after a page reload.
  useEffect(() => {
    onScreenChange?.(screen)
  }, [screen])

  const insuranceDoc = ctx.documents.find(
    (d) => d.document_type === 'vehicle_insurance',
  )

  function updateField(
    key:
      | 'vehicleType'
      | 'make'
      | 'model'
      | 'year'
      | 'colour'
      | 'licencePlate',
    value: string,
  ) {
    ctx.updateForm({ [key]: value } as Partial<typeof ctx.form>)
    ctx.setFieldError(key)
  }

  /** Same rules as the old form's vehicle step. */
  function validateVehicle(): boolean {
    const f = ctx.form
    let ok = true
    if (!f.make.trim()) {
      ctx.setFieldError('make', 'Enter your vehicle make.')
      ok = false
    }
    if (!f.model.trim()) {
      ctx.setFieldError('model', 'Enter your vehicle model.')
      ok = false
    }
    const year = Number(f.year)
    if (!f.year || !Number.isInteger(year) || year < 1990 || year > 2100) {
      ctx.setFieldError('year', 'Enter a vehicle year between 1990 and 2100.')
      ok = false
    }
    if (!f.colour.trim()) {
      ctx.setFieldError('colour', 'Enter your vehicle colour.')
      ok = false
    }
    if (!f.licencePlate.trim()) {
      ctx.setFieldError('licencePlate', 'Enter your licence plate.')
      ok = false
    }
    return ok
  }

  async function onVehicleNext() {
    ctx.setSaveError()
    if (!validateVehicle()) return
    const saved = await ctx.saveVehicle()
    if (saved) setScreen('insurance')
  }

  /** 4 MB limit, enforced before ctx.onFile is called. */
  function checkInsuranceFile(file: File): string | null {
    return file.size > MAX_INSURANCE_BYTES
      ? 'That file is larger than 4 MB. Upload a smaller file.'
      : null
  }

  function onInsuranceFile(file: File | undefined) {
    if (!file) return
    const problem = checkInsuranceFile(file)
    if (problem) {
      setSizeError(problem)
      return
    }
    setSizeError('')
    ctx.onFile('vehicle_insurance', file)
  }

  // ---- Vehicle -------------------------------------------------------
  if (screen === 'vehicle') {
    return (
      <div className="kyc-screen">
        <button
          type="button"
          className="kyc-back"
          onClick={onExit}
          aria-label="Back"
        >
          &larr;
        </button>
        <ProgressBar total={2} filled={1} />
        <div className="kyc-screen-icon">
          <KycIcon name="car" />
        </div>
        <h2 className="kyc-screen-title">Your vehicle</h2>
        <p className="kyc-screen-desc">
          Tell us about the vehicle you&apos;ll use to make deliveries.
        </p>

        <div className="kyc-field">
          <select
            className="kyc-select"
            aria-label="Vehicle type"
            value={ctx.form.vehicleType}
            onChange={(e) => updateField('vehicleType', e.target.value)}
          >
            {!ctx.form.vehicleType && (
              <option value="" disabled>
                Vehicle type
              </option>
            )}
            {VEHICLE_TYPES.map((vehicle) => (
              <option key={vehicle} value={vehicle}>
                {vehicle}
              </option>
            ))}
          </select>
        </div>

        <div className="kyc-field">
          <input
            type="text"
            className="kyc-input"
            placeholder="Make"
            aria-label="Make"
            autoComplete="off"
            value={ctx.form.make}
            onChange={(e) => updateField('make', e.target.value)}
          />
          {ctx.fieldError('make') && (
            <p className="kyc-error">{ctx.fieldError('make')}</p>
          )}
        </div>

        <div className="kyc-field">
          <input
            type="text"
            className="kyc-input"
            placeholder="Model"
            aria-label="Model"
            autoComplete="off"
            value={ctx.form.model}
            onChange={(e) => updateField('model', e.target.value)}
          />
          {ctx.fieldError('model') && (
            <p className="kyc-error">{ctx.fieldError('model')}</p>
          )}
        </div>

        <div className="kyc-field">
          <input
            type="number"
            className="kyc-input"
            placeholder="Year"
            aria-label="Year"
            min={1990}
            max={2100}
            value={ctx.form.year}
            onChange={(e) => updateField('year', e.target.value)}
          />
          {ctx.fieldError('year') && (
            <p className="kyc-error">{ctx.fieldError('year')}</p>
          )}
        </div>

        <div className="kyc-field">
          <input
            type="text"
            className="kyc-input"
            placeholder="Colour"
            aria-label="Colour"
            autoComplete="off"
            value={ctx.form.colour}
            onChange={(e) => updateField('colour', e.target.value)}
          />
          {ctx.fieldError('colour') && (
            <p className="kyc-error">{ctx.fieldError('colour')}</p>
          )}
        </div>

        <div className="kyc-field">
          <input
            type="text"
            className="kyc-input"
            placeholder="Licence plate"
            aria-label="Licence plate"
            autoComplete="off"
            value={ctx.form.licencePlate}
            onChange={(e) => updateField('licencePlate', e.target.value)}
          />
          {ctx.fieldError('licencePlate') && (
            <p className="kyc-error">{ctx.fieldError('licencePlate')}</p>
          )}
        </div>

        <DocUploadRow
          ctx={ctx}
          type="vehicle_registration"
          label="Vehicle registration (optional)"
        />

        {ctx.saveError && <p className="kyc-error">{ctx.saveError}</p>}

        <div className="kyc-actions">
          <button
            type="button"
            className="kyc-btn"
            disabled={ctx.saving}
            onClick={() => void onVehicleNext()}
          >
            NEXT
          </button>
        </div>
      </div>
    )
  }

  // ---- Proof of auto insurance ---------------------------------------
  return (
    <div className="kyc-screen">
      <button
        type="button"
        className="kyc-back"
        onClick={() => setScreen('vehicle')}
        aria-label="Back"
      >
        &larr;
      </button>
      <ProgressBar total={2} filled={2} />
      <div className="kyc-screen-icon">
        <KycIcon name="upload" />
      </div>
      <h2 className="kyc-screen-title">Proof of auto insurance</h2>
      <p className="kyc-screen-desc">
        Here are some tips for your insurance upload:
      </p>
      <ul className="kyc-bullets">
        <li>
          Include your name, policy expiration date, and vehicle
          information for the vehicle you&apos;ll use to make deliveries.
        </li>
        <li>Clearly show document details without cropping anything out.</li>
        <li>
          Position the document right-side up for your smartphone camera or
          scanner.
        </li>
      </ul>

      {insuranceDoc ? (
        <DocUploadRow
          ctx={ctx}
          type="vehicle_insurance"
          checkFile={checkInsuranceFile}
        />
      ) : snapOnly ? (
        <button
          type="button"
          className="kyc-upload"
          style={{ width: '100%', fontFamily: 'inherit' }}
          disabled={Boolean(ctx.uploading['vehicle_insurance'])}
          onClick={() => setCapturingInsurance(true)}
        >
          <span className="kyc-upload-plus">+</span>
          <span>
            {ctx.uploading['vehicle_insurance']
              ? 'Uploading…'
              : 'Take photo'}
          </span>
        </button>
      ) : (
        <>
          <label className="kyc-upload">
            <span className="kyc-upload-plus">+</span>
            <span>Upload</span>
            <input
              type="file"
              accept={INSURANCE_ACCEPT}
              hidden
              disabled={Boolean(ctx.uploading['vehicle_insurance'])}
              onChange={(e) => {
                onInsuranceFile(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </label>
          {canSnap && (
            <button
              type="button"
              className="kyc-btn-grey"
              style={{ marginTop: 12 }}
              disabled={Boolean(ctx.uploading['vehicle_insurance'])}
              onClick={() => setCapturingInsurance(true)}
            >
              {ctx.uploading['vehicle_insurance']
                ? 'Uploading…'
                : 'Take photo'}
            </button>
          )}
        </>
      )}
      {capturingInsurance && (
        <PhotoCapture
          title="Proof of auto insurance"
          onCapture={(file) => {
            setCapturingInsurance(false)
            // Snapped photos are shrunk in the upload pipeline, so
            // the picked-file 4 MB check does not apply to them.
            setSizeError('')
            ctx.onFile('vehicle_insurance', file)
          }}
          onCancel={() => setCapturingInsurance(false)}
        />
      )}

      {snapOnly ? (
        <p className="kyc-file-note">
          Snap a clear photo of your insurance document.
        </p>
      ) : (
        <>
          <p className="kyc-file-note">Formats: PDF, JPG, JPEG, PNG</p>
          <p className="kyc-file-note">File size limit: less than 4 MB</p>
        </>
      )}
      {sizeError && <p className="kyc-error">{sizeError}</p>}
      {ctx.docError['vehicle_insurance'] && (
        <p className="kyc-error">{ctx.docError['vehicle_insurance']}</p>
      )}

      <div className="kyc-actions">
        <button
          type="button"
          className="kyc-btn"
          disabled={
            !insuranceDoc ||
            Boolean(ctx.uploading['vehicle_insurance']) ||
            ctx.saving
          }
          onClick={onExit}
        >
          SUBMIT
        </button>
      </div>
    </div>
  )
}

// Re-exported for StepIdentity's capture screen so the two steps
// share one upload-row pattern (same file name + View + Replace).
export { DocUploadRow, ID_PHOTO_ACCEPT, INSURANCE_ACCEPT }
