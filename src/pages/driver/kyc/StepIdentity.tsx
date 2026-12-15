// Step 3 — Identity verification (KYC rebuild, 2026-12-08).
// Four sub-screens: intro, tips, scan, capture. Copy matches the
// reference screenshots; Spanish labels are translated
// (SIGUIENTE -> NEXT, "Licencia de conducir" -> "Driver's
// license", "Escanee su licencia de conducir" -> "Scan your
// driver's license").
//
// No third-party verification vendor: no vendor name, no
// face-geometry language, no consent screens. The three vendor
// screenshots were read only to know what to leave out. Identity
// ID photos + a selfie video watched by a person, as today
// (VideoCapture says so itself).
//
// The sample photo on the tips screen is a NEUTRAL placeholder —
// a grey box with a simple inline-SVG person silhouette, never
// the real man's photo from the screenshot. The licence card on
// the scan screen is an inline-SVG illustration with generic fake
// placeholder values ("X0000000", "MM/DD/YYYY") and a green
// check; no real person's data.
//
// The capture screen asks for front and back photos of the
// license: the front is stored as 'drivers_licence' and the back
// as 'drivers_licence_back' (migration 0023 added that document
// type; the back photo's id is saved on driver_kyc through
// save_kyc_details()). The front photo is required to submit —
// the application summary counts it as a required item, so
// submitting without it would leave the application "incomplete"
// and the access gate would send the driver back to the hub
// after the Step 4 SUBMIT instead of the under-review page.
//
// Icons come from the shared KycIcons.tsx (shell agent); the
// sample-photo and licence-card illustrations below are inline
// SVGs drawn in this file.

import { useEffect, useState } from 'react'
import type { KycStepProps } from './types'
import {
  KYC_NOT_APPLIED_NOTICE,
  formatSsnInput,
  validateSsn,
} from '../../../lib/kycData'
import VideoCapture from '../../../components/VideoCapture'
import { KycIcon } from './KycIcons'
import { DocUploadRow, ID_PHOTO_ACCEPT } from './StepInsurance'

function ProgressBar({ total, filled }: { total: number; filled: number }) {
  return (
    <div className="kyc-progress" aria-label={`Screen ${filled} of ${total}`}>
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={i < filled ? 'on' : undefined} />
      ))}
    </div>
  )
}

/** Neutral sample-photo placeholder: grey box + person silhouette. */
function SamplePhoto() {
  return (
    <div className="kyc-sample-photo">
      <svg
        viewBox="0 0 240 240"
        role="img"
        aria-label="Sample photo placeholder"
        style={{ display: 'block', width: '100%', height: 'auto' }}
      >
        <rect width="240" height="240" fill="#e8e8ec" />
        <circle cx="120" cy="96" r="42" fill="#b9b9c0" />
        <path d="M48 240c8-62 36-86 72-86s64 24 72 86z" fill="#b9b9c0" />
      </svg>
    </div>
  )
}

/**
 * Sample licence-card illustration: generic silhouette, "STATE" /
 * "Driver License" labels, clearly fake placeholder values, and a
 * green check circle. No real person's data.
 */
function SampleLicenceCard() {
  return (
    <div className="kyc-licence-card">
      <svg
        viewBox="0 0 320 190"
        role="img"
        aria-label="Sample driver's license"
        style={{ display: 'block', width: '100%', height: 'auto' }}
      >
        <rect
          x="3"
          y="3"
          width="314"
          height="184"
          rx="12"
          fill="#ffffff"
          stroke="#35316e"
          strokeWidth="1.5"
        />
        <text
          x="20"
          y="34"
          fontSize="13"
          fontWeight="700"
          fill="#1a1a1a"
          letterSpacing="1.5"
        >
          STATE
        </text>
        <text x="300" y="34" fontSize="11" fill="#6e6e73" textAnchor="end">
          Driver License
        </text>
        <line x1="20" y1="44" x2="300" y2="44" stroke="#d9d9de" strokeWidth="1" />
        <circle cx="60" cy="88" r="20" fill="#c9c9cf" />
        <path d="M28 152c4-24 16-34 32-34s28 10 32 34z" fill="#c9c9cf" />
        <text x="112" y="82" fontSize="12" fill="#333338">
          X0000000
        </text>
        <text x="112" y="102" fontSize="12" fill="#333338">
          MM/DD/YYYY
        </text>
        <text x="112" y="122" fontSize="12" fill="#333338">
          Last Name
        </text>
        <text x="112" y="142" fontSize="12" fill="#333338">
          First Name
        </text>
        <text x="112" y="162" fontSize="12" fill="#333338">
          MM/DD/YYYY
        </text>
        <circle cx="274" cy="152" r="24" fill="#2e9e5b" />
        <path
          d="M264 152l7 7 14-14"
          stroke="#ffffff"
          strokeWidth="3"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  )
}

type IdentityScreen = 'intro' | 'tips' | 'scan' | 'capture'

export default function StepIdentity({
  ctx,
  onExit,
  initialScreen,
  onScreenChange,
}: KycStepProps) {
  const [screen, setScreen] = useState<IdentityScreen>(
    initialScreen === 'tips' ||
      initialScreen === 'scan' ||
      initialScreen === 'capture'
      ? initialScreen
      : 'intro',
  )

  // Tell the shell which screen the driver is on, so it can
  // reopen the step here after a page reload.
  useEffect(() => {
    onScreenChange?.(screen)
  }, [screen])

  const alreadySubmitted =
    ctx.kycStatus === 'pending' || ctx.kycStatus === 'approved'
  // The SSN is stored with the form, so it is normally already
  // here. When it is missing (entered before storage existed,
  // or a review sent the application back after the stored copy
  // was cleared at submit), the capture screen asks for it
  // right there instead of bouncing the driver back to Personal
  // details — which is locked once submitted (Ann, 2026-12-11).
  const [showSsnFields] = useState(() => !validateSsn(ctx.ssn))
  const showReviewNote =
    (ctx.kycStatus === 'rejected' || ctx.kycStatus === 'needs_info') &&
    Boolean(ctx.kycReviewNote)

  async function onSubmit() {
    ctx.setSaveError()
    if (!validateSsn(ctx.ssn)) {
      ctx.setSaveError('Enter your 9-digit Social Security number.')
      return
    }
    if (
      showSsnFields &&
      ctx.ssn.replace(/\D/g, '') !== ctx.confirmSsn.replace(/\D/g, '')
    ) {
      ctx.setSaveError('Social Security numbers do not match.')
      return
    }
    const licencePhoto = ctx.documents.find(
      (d) => d.document_type === 'drivers_licence',
    )
    if (!licencePhoto) {
      ctx.setSaveError(
        'Upload a photo of the front of your driver\u2019s license to continue.',
      )
      return
    }
    const idPhoto = ctx.documents.find(
      (d) => d.document_type === 'id_photo',
    )
    if (!idPhoto) {
      ctx.setSaveError(
        'Upload a photo of your government-issued ID to continue.',
      )
      return
    }
    if (!ctx.videoPath) {
      ctx.setSaveError(
        'Your verification video is not uploaded yet — if you already picked or recorded one, tap "Use this video" below the preview to upload it.',
      )
      return
    }
    const ok = await ctx.submitIdentity()
    if (ok) onExit()
  }

  // ---- Intro ---------------------------------------------------------
  if (screen === 'intro') {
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
        <ProgressBar total={4} filled={1} />
        <div className="kyc-screen-icon">
          <KycIcon name="camera" />
        </div>
        <h2 className="kyc-screen-title">Verifying your identity</h2>
        <p className="kyc-screen-desc">
          You&apos;ll need to have your driver&apos;s license and smartphone
          camera ready to go.
        </p>
        <h3 className="kyc-screen-sub">Driver&apos;s license</h3>
        <p className="kyc-screen-desc">
          A current driver&apos;s license is required to shop and deliver on
          the Toggle Driver&trade; app.
        </p>
        <p className="kyc-screen-desc">
          We&apos;ll ask for pictures of your license that fully and clearly
          show the front and back.
        </p>
        <h3 className="kyc-screen-sub">Photo check</h3>
        <p className="kyc-screen-desc">
          We&apos;ll ask for a selfie to match it with your driver&apos;s
          license photo. That selfie will be your driver photo, but you can
          change it later, too.
        </p>
        <p className="kyc-screen-desc">To take a good photo:</p>
        <ul className="kyc-bullets">
          <li>Make sure you&apos;re in a well-lit area;</li>
          <li>Take off sunglasses or face masks;</li>
        </ul>
        <div className="kyc-actions">
          <button
            type="button"
            className="kyc-btn"
            onClick={() => setScreen('tips')}
          >
            NEXT
          </button>
        </div>
      </div>
    )
  }

  // ---- Photo tips ----------------------------------------------------
  if (screen === 'tips') {
    return (
      <div className="kyc-screen">
        <button
          type="button"
          className="kyc-back"
          onClick={() => setScreen('intro')}
          aria-label="Back"
        >
          &larr;
        </button>
        <ProgressBar total={4} filled={2} />
        <p className="kyc-screen-desc">
          Keep in mind that we&apos;ll have to reject any photos with
          inappropriate content, like nudity, profanity, or rude hand
          gestures.
        </p>
        <p className="kyc-screen-sub">Sample photo</p>
        <SamplePhoto />
        <div className="kyc-actions">
          <button
            type="button"
            className="kyc-btn"
            onClick={() => setScreen('scan')}
          >
            NEXT
          </button>
        </div>
      </div>
    )
  }

  // ---- Scan your driver's license ------------------------------------
  if (screen === 'scan') {
    return (
      <div className="kyc-screen">
        <button
          type="button"
          className="kyc-back"
          onClick={() => setScreen('tips')}
          aria-label="Back"
        >
          &larr;
        </button>
        <ProgressBar total={4} filled={3} />
        <h2 className="kyc-screen-title">Scan your driver&apos;s license</h2>
        <p className="kyc-screen-desc">
          To get started, have your printed driver&apos;s license handy.
        </p>
        <SampleLicenceCard />
        <div className="kyc-actions">
          <button
            type="button"
            className="kyc-btn"
            onClick={() => setScreen('capture')}
          >
            NEXT
          </button>
        </div>
      </div>
    )
  }

  // ---- Capture -------------------------------------------------------
  // States, in order: setup not applied yet -> already submitted ->
  // the capture form (with SSN fields at the top when the stored
  // SSN is missing, and the review note above it when a review
  // asked for more).
  return (
    <div className="kyc-screen">
      <button
        type="button"
        className="kyc-back"
        onClick={() => setScreen('scan')}
        aria-label="Back"
      >
        &larr;
      </button>
      <ProgressBar total={4} filled={4} />

      {ctx.kycUnavailable ? (
        <>
          <p className="kyc-empty">{KYC_NOT_APPLIED_NOTICE}</p>
          <div className="kyc-actions">
            <button type="button" className="kyc-btn" onClick={onExit}>
              Back to hub
            </button>
          </div>
        </>
      ) : alreadySubmitted ? (
        <>
          <p className="kyc-empty">
            Your identity verification is already submitted.
          </p>
          <div className="kyc-actions">
            <button type="button" className="kyc-btn" onClick={onExit}>
              Back to hub
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="kyc-screen-desc">
            Upload a photo of the front of your driver&apos;s license and a
            photo of your government-issued ID, then record a short selfie
            video.
          </p>
          {showReviewNote && (
            <p className="kyc-empty">What we need: {ctx.kycReviewNote}</p>
          )}

          {showSsnFields && (
            <>
              <h3 className="kyc-screen-sub">Social Security number</h3>
              {ctx.kycSsnLast4 && (
                <p className="kyc-hint">
                  Social Security number on file: •••-••-
                  {ctx.kycSsnLast4.replace(/\D/g, '').slice(-4)}. Enter
                  it again to resubmit.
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
            </>
          )}

          <h3 className="kyc-screen-sub">Driver&apos;s license</h3>
          <DocUploadRow
            ctx={ctx}
            type="drivers_licence"
            hint="Photo of the front of your driver's license."
          />

          <h3 className="kyc-screen-sub">
            Back of your driver&apos;s license
          </h3>
          <DocUploadRow
            ctx={ctx}
            type="drivers_licence_back"
            hint="Photo of the back of your driver's license."
          />

          <h3 className="kyc-screen-sub">
            Photo of your government-issued ID
          </h3>
          <DocUploadRow
            ctx={ctx}
            type="id_photo"
            accept={ID_PHOTO_ACCEPT}
            hint="JPEG or PNG only."
          />

          <h3 className="kyc-screen-sub">Selfie video</h3>
          <div className="kyc-video">
            <VideoCapture
              onVideoReady={ctx.onVideoReady}
              existingVideoPath={ctx.videoPath}
              disabled={ctx.saving}
            />
          </div>

          {ctx.saveError && <p className="kyc-error">{ctx.saveError}</p>}

          <div className="kyc-actions">
            <button
              type="button"
              className="kyc-btn"
              disabled={
                ctx.saving ||
                Boolean(ctx.uploading['drivers_licence']) ||
                Boolean(ctx.uploading['drivers_licence_back']) ||
                Boolean(ctx.uploading['id_photo'])
              }
              onClick={() => void onSubmit()}
            >
              Submit for review
            </button>
          </div>
        </>
      )}
    </div>
  )
}
