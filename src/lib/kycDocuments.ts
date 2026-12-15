// The five Step 4 documents for the rebuilt KYC flow (2026-12-08).
// Order matches the reference screenshot: Background Check Disclosure
// first (with the indigo OPEN pill), then the four others.
//
// The Background Check Disclosure text is copied EXACTLY from the
// reference screenshot, including the mid-sentence ending ("...").
// The other four documents were written by Muse in the same plain
// style — each carries that note directly above it. Do NOT copy the
// real app's wording (we don't have it). No Persona, biometrics, or
// facial-geometry text anywhere in these documents.

export type KycDocumentKey =
  | 'background_check'
  | 'california'
  | 'fcra'
  | 'state_notice'
  | 'motor_vehicle'

export interface KycDocument {
  key: KycDocumentKey
  /** Row title in the documents list. */
  title: string
  /** Centred inner heading shown at the top of the document view. */
  heading: string
  /** Body paragraphs, rendered in order. */
  body: string[]
}

export const KYC_DOCUMENTS: KycDocument[] = [
  {
    key: 'background_check',
    title: 'Background Check Disclosure',
    heading: 'BACKGROUND CHECK DISCLOSURE DOCUMENT',
    body: [
      'Toggle Driver (the "Company") may order a "consumer report" (a background report) on you from a consumer reporting agency ("CRA") in connection with your proposal to enter into an independent contractor engagement, (including while awaiting openings in your zone), and if you are engaged, may order additional background reports on you from a CRA while you are engaged (including active, inactive or paused status), and while you are involved in any appeal, pre-arbitration, or arbitration process relating to your...',
    ],
  },
  // Written by Muse, not the real app's wording — needs a lawyer's eye before real drivers sign.
  {
    key: 'california',
    title: 'California Disclosure',
    heading: 'CALIFORNIA DISCLOSURE',
    body: [
      'Under the California Investigative Consumer Reporting Agencies Act (California Civil Code Section 1786 and following) and the California Consumer Credit Reporting Agencies Act, Toggle Driver may obtain a consumer report and/or an investigative consumer report about you from a consumer reporting agency in connection with your proposal to enter into an independent contractor engagement, including while you are awaiting openings in your zone, and if you are engaged, while you are engaged.',
      'The report may include information about your character, general reputation, personal characteristics, and mode of living, and may cover criminal history, driving records, employment and education history, and other public records.',
      'You have the right to request a copy of any report obtained about you, and to request disclosure of the nature and scope of any investigative consumer report. You also have the right to dispute any information in a report that you believe is inaccurate or incomplete.',
    ],
  },
  // Written by Muse, not the real app's wording — needs a lawyer's eye before real drivers sign.
  {
    key: 'fcra',
    title: 'FCRA Summary of Rights',
    heading: 'SUMMARY OF YOUR RIGHTS UNDER THE FAIR CREDIT REPORTING ACT',
    body: [
      'You have rights under the federal Fair Credit Reporting Act (FCRA). You have the right to be told if information in your file has been used against you. You have the right to know what is in your file, and to request a free copy of your file once every 12 months from each of the nationwide consumer reporting agencies. You have the right to ask for your credit score.',
      'You have the right to dispute information in your file that you believe is incomplete or inaccurate, and the reporting agency must investigate your dispute. You have the right to have inaccurate, incomplete, or unverifiable information corrected or removed, usually within 30 days. You have the right to add a statement to your file if a dispute is not resolved to your satisfaction.',
      'You have the right to seek damages from anyone who violates the FCRA, including a person who obtains your report without a permissible purpose. You also have the right to place a security freeze on your file and to opt out of prescreened offers of credit and insurance. For more information, visit the Consumer Financial Protection Bureau at consumerfinance.gov.',
    ],
  },
  // Written by Muse, not the real app's wording — needs a lawyer's eye before real drivers sign.
  {
    key: 'state_notice',
    title: 'State Notice',
    heading: 'STATE NOTICE',
    body: [
      'Your rights under state law may provide additional protections beyond federal law. Depending on the state where you live or where you will be driving, you may have the right to receive a copy of any consumer report obtained about you, to be told the name and address of the consumer reporting agency that prepared it, and to request disclosure of the nature and scope of any investigative consumer report.',
      'You may also have the right to dispute information in a report that you believe is inaccurate or incomplete and to have it corrected or removed. Some states limit the types of information that may be reported, such as arrests that did not lead to a conviction, or information older than a certain number of years.',
      'Toggle Driver will obtain consumer reports only as permitted by the laws of your state, and only for the purposes described in the Background Check Disclosure.',
    ],
  },
  // Written by Muse, not the real app's wording — needs a lawyer's eye before real drivers sign.
  {
    key: 'motor_vehicle',
    title: 'Motor Vehicle Record Authorization',
    heading: 'MOTOR VEHICLE RECORD AUTHORIZATION',
    body: [
      'I authorize Toggle Driver to obtain my motor vehicle record from the department of motor vehicles (or equivalent agency) in each state where I hold or have held a driver\u2019s license, and to obtain updated motor vehicle records from time to time while I am engaged as an independent contractor driver.',
      'I understand that my motor vehicle record may include information about my driving history, including traffic violations, accidents, license suspensions or revocations, and the status and class of my license. Toggle Driver will use this information only to evaluate my eligibility to drive, to verify that I meet its safety requirements, and to comply with applicable law.',
      'I understand that I may revoke this authorization in writing, but that doing so may affect my eligibility to continue driving with Toggle Driver.',
    ],
  },
]

/**
 * True only when every Step 4 document has a signature in the
 * stored document_signatures map — i.e. the driver reached the
 * final Step 4 SUBMIT (finishApplication saves the full map).
 * The Step 3 submit sets driver_kyc.status='pending' BEFORE
 * Step 4, so 'pending' alone does not mean submitted; this is
 * the signal the access gate uses to tell "still finishing
 * KYC" apart from "under review" (2026-12-12 lockout fix).
 */
export function allKycDocumentsSigned(
  signatures:
    | Record<string, { signature?: unknown } | null | undefined>
    | null
    | undefined,
): boolean {
  if (!signatures) return false
  return KYC_DOCUMENTS.every((doc) => {
    const entry = signatures[doc.key]
    return (
      typeof entry?.signature === 'string' &&
      entry.signature.trim().length > 0
    )
  })
}
