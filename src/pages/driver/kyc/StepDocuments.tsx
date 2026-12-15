// Step 4 — Documents (KYC rebuild, 2026-12-08).
// Two views: the documents list, then the document view for the
// opened document. The final SUBMIT calls ctx.finishApplication()
// (full-page navigation to /driver, handled by the shell).
// Copy matches the reference screenshots; Spanish labels are
// translated (ABIERTO -> OPEN, ENVIAR -> SUBMIT, FIRMAR -> SIGN).
// The signature is the Step 1 electronic signature (ctx.signature);
// signing a document marks it in ctx.docSigned via
// ctx.signDocument(key). The signatures are persisted with the KYC
// details (save_kyc_details(), migration 0023) at the final SUBMIT.

import { useEffect, useState } from 'react'
import type { KycStepProps } from './types'
import {
  KYC_DOCUMENTS,
  type KycDocument,
  type KycDocumentKey,
} from '../../../lib/kycDocuments'

/**
 * Green check mark. KycIcons.tsx (shell agent) does not exist yet,
 * so the check is drawn inline here — swap it for the shared icon
 * once KycIcons.tsx lands.
 */
function CheckIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={16}
      height={16}
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M20 6L9 17l-5-5" />
    </svg>
  )
}

export default function StepDocuments({
  ctx,
  onExit,
  initialScreen,
  onScreenChange,
}: KycStepProps) {
  const initialKey =
    KYC_DOCUMENTS.some((d) => d.key === initialScreen) &&
    initialScreen !== 'list'
      ? (initialScreen as KycDocumentKey)
      : null
  const [openKey, setOpenKey] = useState<KycDocumentKey | null>(initialKey)

  // Tell the shell which document (or the list) the driver is
  // on, so it can reopen the step here after a page reload.
  useEffect(() => {
    onScreenChange?.(openKey ?? 'list')
  }, [openKey])

  const allSigned = KYC_DOCUMENTS.every((doc) => ctx.docSigned[doc.key])

  // ---- Document view -------------------------------------------------
  if (openKey) {
    const doc: KycDocument =
      KYC_DOCUMENTS.find((d) => d.key === openKey) ?? KYC_DOCUMENTS[0]
    const hasSignature = ctx.signature.trim().length > 0

    return (
      <div className="kyc-screen">
        <button
          type="button"
          className="kyc-back"
          onClick={() => setOpenKey(null)}
          aria-label="Back to documents"
        >
          &larr;
        </button>
        <h2 className="kyc-screen-title">{doc.title}</h2>
        <h3 className="kyc-doc-heading">{doc.heading}</h3>
        {doc.body.map((paragraph, i) => (
          <p key={i} className="kyc-doc-text">
            {paragraph}
          </p>
        ))}

        {hasSignature ? (
          <div className="kyc-sig-box">
            <span className="kyc-sig-text">{ctx.signature}</span>
          </div>
        ) : (
          <input
            type="text"
            className="kyc-sig-box kyc-sig-text"
            placeholder="Type your name to sign"
            aria-label="Type your name to sign"
            value={ctx.signature}
            onChange={(e) => ctx.setSignature(e.target.value)}
            autoComplete="name"
          />
        )}

        <div className="kyc-actions">
          <button
            type="button"
            className="kyc-btn"
            disabled={!hasSignature}
            onClick={() => {
              ctx.signDocument(doc.key)
              setOpenKey(null)
            }}
          >
            SIGN
          </button>
        </div>
      </div>
    )
  }

  // ---- List view ------------------------------------------------------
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
      <h2 className="kyc-screen-title">Documents</h2>
      <p className="kyc-screen-desc">
        We&apos;ll need you to review and sign these documents to process
        your sign-up request.
      </p>

      {KYC_DOCUMENTS.map((doc) => {
        const signed = Boolean(ctx.docSigned[doc.key])
        return (
          <button
            key={doc.key}
            type="button"
            className="kyc-doc-row"
            onClick={() => setOpenKey(doc.key)}
            aria-label={`${doc.title}${signed ? ', signed' : ''}`}
          >
            <span className="kyc-doc-name">{doc.title}</span>
            {signed ? (
              <span className="kyc-doc-signed">
                <CheckIcon /> Signed
              </span>
            ) : doc.key === 'background_check' ? (
              <span className="kyc-doc-open">OPEN</span>
            ) : null}
          </button>
        )
      })}

      <div className="kyc-actions">
        <button
          type="button"
          className="kyc-btn"
          disabled={!allSigned}
          onClick={() => ctx.finishApplication()}
        >
          SUBMIT
        </button>
      </div>
    </div>
  )
}
