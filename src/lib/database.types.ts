// Database row types for the Supabase PostgreSQL schema (Stage 2).
// These mirror supabase/migrations/0001_init.sql. They are the typed shape
// of the tables the client talks to; Stage 3 reads/writes profiles,
// driver_profiles, driver_documents and driver_vehicles through them,
// and Stage 4 reads/writes the delivery, earnings, payout, offer,
// notification, support and availability tables through
// src/lib/driverData.ts.
//
// Money is numeric(12,2) in the database and number here. Never use float
// arithmetic on money server-side; adjustments are append-only rows.

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type DriverStatus =
  | 'pending'
  | 'under_review'
  | 'waitlisted'
  | 'approved'
  | 'rejected'
  | 'suspended'
  | 'deactivated'

export type DocumentType =
  | 'drivers_licence'
  | 'drivers_licence_back'
  | 'vehicle_registration'
  | 'vehicle_insurance'
  | 'proof_of_address'
  | 'background_check'
  | 'id_photo'
  | 'other'

export type DocumentStatus =
  | 'pending'
  | 'under_review'
  | 'approved'
  | 'rejected'
  | 'expired'

export type DeliveryStatus =
  | 'pending'
  | 'awaiting_assignment'
  | 'assigned'
  | 'accepted'
  | 'en_route_to_pickup'
  | 'arrived_at_pickup'
  | 'picked_up'
  | 'in_transit'
  | 'arrived_at_destination'
  | 'delivered'
  | 'failed'
  | 'cancelled'

export type AssignmentStatus =
  | 'offered'
  | 'accepted'
  | 'declined'
  | 'reassigned'
  | 'completed'
  | 'cancelled'

export type PayoutStatus = 'under_review' | 'processing' | 'paid_out'

export type OfferStatus = 'draft' | 'active' | 'paused' | 'expired' | 'cancelled'
export type OfferResponseStatus = 'pending' | 'accepted' | 'declined' | 'expired'
export type TicketStatus = 'open' | 'in_progress' | 'waiting_on_driver' | 'resolved' | 'closed'
export type NotificationChannel = 'in_app' | 'email' | 'sms'

export type ProfileRow = {
  id: string
  email: string
  first_name: string | null
  last_name: string | null
  phone: string | null
  role: 'driver' | 'admin' | 'operations'
  created_at: string
  updated_at: string
}

export type DriverProfileRow = {
  id: string
  user_id: string
  status: DriverStatus
  date_of_birth: string | null
  address_line1: string | null
  address_line2: string | null
  city: string | null
  state: string | null
  postal_code: string | null
  licence_number: string | null
  licence_expiry: string | null
  background_check_status: string | null
  approved_at: string | null
  approved_by: string | null
  rejection_reason: string | null
  suspended_at: string | null
  suspension_reason: string | null
  /** Soft delete (migration 0016): set when an admin deletes the
   *  driver record. Soft-deleted drivers are excluded from the
   *  admin driver list by default; the row and its history are kept. */
  deleted_at: string | null
  /** KYC exemption (migration 0025): true for drivers created by
   *  an admin, who skip identity verification and the waitlist and
   *  go straight to the Driver Portal. */
  kyc_exempt: boolean
  /** Storage path of the profile picture in the
   *  driver-profile-pictures bucket (migration 0025), or null. */
  profile_picture_path: string | null
  /** In-progress KYC form draft (migration 0028): the pre-submit
   *  form state mirrored server-side so closing the tab never
   *  loses it on phones whose browser clears local storage.
   *  Shape is KycDraft in src/lib/kycData.ts. Never contains the
   *  SSN value or bank account/routing numbers. Null when there
   *  is no draft (never started, or cleared at the Step 4
   *  SUBMIT). */
  kyc_draft: Json | null
  created_at: string
  updated_at: string
}

export type DriverDocumentRow = {
  id: string
  driver_id: string
  document_type: DocumentType
  storage_bucket: string
  storage_path: string
  file_name: string | null
  status: DocumentStatus
  reviewed_by: string | null
  reviewed_at: string | null
  review_note: string | null
  expires_at: string | null
  created_at: string
  updated_at: string
}

export type DriverVehicleRow = {
  id: string
  driver_id: string
  vehicle_type: string
  make: string | null
  model: string | null
  year: number | null
  colour: string | null
  licence_plate: string | null
  is_primary: boolean
  is_active: boolean
  created_at: string
  updated_at: string
}

export type DriverAvailabilityRow = {
  id: string
  driver_id: string
  is_online: boolean
  available_from: string | null
  available_until: string | null
  service_area: string | null
  created_at: string
  updated_at: string
}

export type DeliveryRow = {
  id: string
  reference_number: string
  status: DeliveryStatus
  priority: 'standard' | 'express' | 'urgent'
  pickup_contact_name: string | null
  pickup_contact_phone: string | null
  pickup_address: string
  pickup_instructions: string | null
  destination_contact_name: string | null
  destination_contact_phone: string | null
  destination_address: string
  delivery_instructions: string | null
  special_handling: string | null
  scheduled_pickup_at: string | null
  scheduled_delivery_at: string | null
  delivery_fee: number
  driver_compensation: number
  admin_notes: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export type DeliveryItemRow = {
  id: string
  delivery_id: string
  description: string
  quantity: number
  special_handling: string | null
  created_at: string
}

export type DeliveryAssignmentRow = {
  id: string
  delivery_id: string
  driver_id: string
  status: AssignmentStatus
  assigned_by: string | null
  assigned_at: string
  responded_at: string | null
  reassignment_reason: string | null
  previous_assignment_id: string | null
  created_at: string
  updated_at: string
}

export type DeliveryEventRow = {
  id: string
  delivery_id: string
  assignment_id: string | null
  driver_id: string | null
  event_type: string
  status_after: DeliveryStatus | null
  latitude: number | null
  longitude: number | null
  note: string | null
  is_correction: boolean
  corrects_event_id: string | null
  correction_reason: string | null
  corrected_by: string | null
  created_at: string
}

export type ProofOfDeliveryRow = {
  id: string
  delivery_id: string
  assignment_id: string | null
  driver_id: string
  storage_bucket: string
  storage_path: string
  file_name: string | null
  notes: string | null
  submitted_at: string
}

export type DriverEarningRow = {
  id: string
  driver_id: string
  delivery_id: string | null
  assignment_id: string | null
  amount: number
  earning_type: 'delivery' | 'tip' | 'bonus' | 'incentive' | 'adjustment'
  description: string | null
  payout_id: string | null
  created_at: string
}

export type EarningsAdjustmentRow = {
  id: string
  earning_id: string | null
  driver_id: string
  amount: number
  reason: string
  created_by: string | null
  created_at: string
}

export type PayoutRow = {
  id: string
  driver_id: string
  /** The delivery this payout pays for (added by migration 0007).
   *  Until 0007 is applied the column does not exist — code resolves
   *  the delivery through the payout's linked earnings rows instead
   *  and never reads this field (see resolvePayoutDeliveries in
   *  src/lib/financeData.ts). */
  delivery_id: string | null
  amount: number
  status: PayoutStatus
  period_start: string | null
  period_end: string | null
  processed_by: string | null
  processed_at: string | null
  failure_reason: string | null
  /** Stellar payout evidence (migration 0029). */
  stellar_tx_hash?: string | null
  stellar_asset?: string | null
  stellar_destination?: string | null
  created_at: string
  updated_at: string
}

/** One driver's bank / payment details, entered at the KYC step of
 *  onboarding (added by migration 0007). Only the bank name and the
 *  last 4 digits of the account number are ever shown — the full
 *  account and routing numbers are never displayed, logged or put in
 *  an audit row (see maskAccountNumber in src/lib/driverProfile.ts). */
export type DriverPayoutAccountRow = {
  id: string
  driver_id: string
  bank_name: string
  account_holder_name: string
  account_number: string
  routing_number: string
  payment_method: 'bank_transfer' | 'stellar'
  stellar_address?: string | null
  stellar_asset?: 'XLM' | 'USDC' | null
  created_at: string
  updated_at: string
}

/**
 * One driver's identity verification record (added by migration
 * 0017). The full SSN lives here and is NEVER read through a plain
 * SELECT — there is no SELECT policy on driver_kyc at all. Reads
 * go through masked_kyc() (status + last 4 + links) or, for a
 * Super Admin, kyc_ssn() (full value). See src/lib/kycData.ts.
 */
export type DriverKycRow = {
  driver_id: string
  ssn: string
  ssn_last4: string
  id_document_id: string | null
  video_path: string | null
  status: 'not_submitted' | 'pending' | 'approved' | 'rejected' | 'needs_info'
  submitted_at: string | null
  reviewed_by: string | null
  reviewed_at: string | null
  review_note: string | null
  /** Admin's free-text message for the driver (migration 0019). */
  admin_message: string | null
  /** Optional communications email (migration 0023, Step 1 Name
   *  screen) — where the driver wants application emails sent. */
  comms_email: string | null
  /** Licence "State issued" (migration 0023, Step 1 licence
   *  screen). */
  licence_state_issued: string | null
  /** Electronic signature name (migration 0023, Step 1) — also
   *  reused as the signature on each Step 4 document. */
  electronic_signature: string | null
  /** One signature per Step 4 document (migration 0023), keyed by
   *  the document key in src/lib/kycDocuments.ts. Each value is
   *  {"signature": "...", "signed_at": "..."}. */
  document_signatures: Json
  /** Non-Disclosure agreement accepted (migration 0023, Step 1). */
  nda_accepted: boolean
  /** When the NDA was first accepted (migration 0023, stamped
   *  server-side by save_kyc_details()). */
  nda_accepted_at: string | null
  /** Link to the back-of-licence photo's driver_documents row
   *  (migration 0023, Step 3), mirroring id_document_id. */
  licence_back_document_id: string | null
  created_at: string
  updated_at: string
}

export type PayoutTransactionRow = {
  id: string
  payout_id: string
  transaction_type: string
  amount: number
  reference: string | null
  created_at: string
}

export type DriverOfferRow = {
  id: string
  title: string
  description: string | null
  incentive_amount: number
  status: OfferStatus
  starts_at: string | null
  ends_at: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export type OfferEligibilityRow = {
  id: string
  offer_id: string
  driver_id: string
  eligible: boolean
  reason: string | null
  created_at: string
}

export type OfferResponseRow = {
  id: string
  offer_id: string
  driver_id: string
  status: OfferResponseStatus
  responded_at: string | null
  created_at: string
  updated_at: string
}

export type NotificationRow = {
  id: string
  user_id: string
  title: string
  body: string | null
  channel: NotificationChannel
  related_delivery_id: string | null
  related_offer_id: string | null
  is_read: boolean
  read_at: string | null
  created_at: string
  deleted_at: string | null
}

export type SupportTicketRow = {
  id: string
  driver_id: string
  subject: string
  category: string | null
  status: TicketStatus
  assigned_to: string | null
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export type SupportMessageRow = {
  id: string
  ticket_id: string
  sender_id: string
  body: string
  created_at: string
}

/**
 * Admin-only internal note on a support ticket (migration 0008).
 * NOT applied live yet — this type exists so the client compiles;
 * src/lib/supportData.ts detects the missing table at runtime and
 * reports it. Notes are never shown to the driver.
 */
export type SupportTicketNoteRow = {
  id: string
  ticket_id: string
  author_id: string
  body: string
  created_at: string
}

export type AdminRoleRow = {
  id: string
  user_id: string
  role_name: string
  is_active: boolean
  granted_by: string | null
  granted_at: string
}

export type AdminPermissionRow = {
  id: string
  role_name: string
  permission: string
  created_at: string
}

/** One message from the public Contact form (added by migration
 *  0009). Submitted unauthenticated; triaged by support admins.
 *  No audit row is written for the submission itself (there is no
 *  signed-in actor); triage actions are audited (see
 *  src/lib/contactData.ts). */
export type ContactMessageRow = {
  id: string
  name: string
  email: string
  message: string
  is_read: boolean
  resolved_at: string | null
  resolved_by: string | null
  created_at: string
}

export type AuditLogRow = {
  id: string
  actor_id: string | null
  action: string
  target_type: string | null
  target_id: string | null
  previous_value: Json | null
  new_value: Json | null
  reason: string | null
  created_at: string
}

/** The masked_kyc() RPC return shape: DriverKycRow without the
 *  full SSN and without the bookkeeping timestamps. */
export type MaskedKycRow = Omit<DriverKycRow, 'ssn' | 'created_at' | 'updated_at'>

/** Minimal Database shape for the typed Supabase client. */
export interface Database {
  public: {
    Tables: {
      profiles: { Row: ProfileRow; Insert: Partial<ProfileRow>; Update: Partial<ProfileRow>; Relationships: [] }
      driver_profiles: { Row: DriverProfileRow; Insert: Partial<DriverProfileRow>; Update: Partial<DriverProfileRow>; Relationships: [] }
      driver_documents: { Row: DriverDocumentRow; Insert: Partial<DriverDocumentRow>; Update: Partial<DriverDocumentRow>; Relationships: [] }
      driver_vehicles: { Row: DriverVehicleRow; Insert: Partial<DriverVehicleRow>; Update: Partial<DriverVehicleRow>; Relationships: [] }
      driver_availability: { Row: DriverAvailabilityRow; Insert: Partial<DriverAvailabilityRow>; Update: Partial<DriverAvailabilityRow>; Relationships: [] }
      deliveries: { Row: DeliveryRow; Insert: Partial<DeliveryRow>; Update: Partial<DeliveryRow>; Relationships: [] }
      delivery_items: { Row: DeliveryItemRow; Insert: Partial<DeliveryItemRow>; Update: Partial<DeliveryItemRow>; Relationships: [] }
      delivery_assignments: { Row: DeliveryAssignmentRow; Insert: Partial<DeliveryAssignmentRow>; Update: Partial<DeliveryAssignmentRow>; Relationships: [] }
      delivery_events: { Row: DeliveryEventRow; Insert: Partial<DeliveryEventRow>; Update: Partial<DeliveryEventRow>; Relationships: [] }
      proof_of_delivery: { Row: ProofOfDeliveryRow; Insert: Partial<ProofOfDeliveryRow>; Update: Partial<ProofOfDeliveryRow>; Relationships: [] }
      driver_earnings: { Row: DriverEarningRow; Insert: Partial<DriverEarningRow>; Update: Partial<DriverEarningRow>; Relationships: [] }
      earnings_adjustments: { Row: EarningsAdjustmentRow; Insert: Partial<EarningsAdjustmentRow>; Update: Partial<EarningsAdjustmentRow>; Relationships: [] }
      payouts: { Row: PayoutRow; Insert: Partial<PayoutRow>; Update: Partial<PayoutRow>; Relationships: [] }
      payout_transactions: { Row: PayoutTransactionRow; Insert: Partial<PayoutTransactionRow>; Update: Partial<PayoutTransactionRow>; Relationships: [] }
      driver_payout_accounts: { Row: DriverPayoutAccountRow; Insert: Partial<DriverPayoutAccountRow>; Update: Partial<DriverPayoutAccountRow>; Relationships: [] }
      driver_kyc: { Row: DriverKycRow; Insert: Partial<DriverKycRow>; Update: Partial<DriverKycRow>; Relationships: [] }
      driver_offers: { Row: DriverOfferRow; Insert: Partial<DriverOfferRow>; Update: Partial<DriverOfferRow>; Relationships: [] }
      offer_eligibility: { Row: OfferEligibilityRow; Insert: Partial<OfferEligibilityRow>; Update: Partial<OfferEligibilityRow>; Relationships: [] }
      offer_responses: { Row: OfferResponseRow; Insert: Partial<OfferResponseRow>; Update: Partial<OfferResponseRow>; Relationships: [] }
      notifications: { Row: NotificationRow; Insert: Partial<NotificationRow>; Update: Partial<NotificationRow>; Relationships: [] }
      support_tickets: { Row: SupportTicketRow; Insert: Partial<SupportTicketRow>; Update: Partial<SupportTicketRow>; Relationships: [] }
      support_messages: { Row: SupportMessageRow; Insert: Partial<SupportMessageRow>; Update: Partial<SupportMessageRow>; Relationships: [] }
      contact_messages: { Row: ContactMessageRow; Insert: Partial<ContactMessageRow>; Update: Partial<ContactMessageRow>; Relationships: [] }
      support_ticket_notes: { Row: SupportTicketNoteRow; Insert: Partial<SupportTicketNoteRow>; Update: Partial<SupportTicketNoteRow>; Relationships: [] }
      admin_roles: { Row: AdminRoleRow; Insert: Partial<AdminRoleRow>; Update: Partial<AdminRoleRow>; Relationships: [] }
      admin_permissions: { Row: AdminPermissionRow; Insert: Partial<AdminPermissionRow>; Update: Partial<AdminPermissionRow>; Relationships: [] }
      audit_logs: { Row: AuditLogRow; Insert: Partial<AuditLogRow>; Update: Partial<AuditLogRow>; Relationships: [] }
    }
    Views: Record<string, never>
    Functions: {
      is_admin: { Args: Record<string, never>; Returns: boolean }
      has_permission: { Args: { perm: string }; Returns: boolean }
      is_driver_owner: { Args: { p_driver_id: string }; Returns: boolean }
      // audit_action() (0004_functions.sql) inserts one audit_logs row
      // with actor_id = auth.uid() server-side and returns its id.
      // p_target_id is null for actions with no single target row
      // (for example the roles seed, which touches many rows at once).
      audit_action: {
        Args: {
          p_action: string
          p_target_type: string
          p_target_id: string | null
          p_previous_value: Json | null
          p_new_value: Json | null
          p_reason: string | null
        }
        Returns: string
      }
      // masked_payout_account() (0012) returns bank name, account
      // holder name and last 4 digits only — never the full account
      // or routing number. The caller must be the owning driver or
      // an admin with payouts.process.
      masked_payout_account: {
        Args: { p_driver_id: string }
        Returns: Array<{
          bank_name: string
          account_holder_name: string
          account_last4: string
        }>
      }
      // kyc_ssn() (0017) returns the FULL SSN for one driver, gated
      // server-side on has_permission('kyc.approve'). Never call it
      // without that check — see loadKycForDriver in kycData.ts.
      kyc_ssn: { Args: { p_driver_id: string }; Returns: string | null }
      // masked_kyc() (0017) returns the masked KYC record: status,
      // last 4 of the SSN, ID photo link, video path and the
      // submitted / reviewed fields — never the full SSN. The caller
      // must be the owning driver or an admin with kyc.view /
      // kyc.approve.
      masked_kyc: {
        Args: { p_driver_id: string }
        Returns: Array<MaskedKycRow>
      }
      // kyc_queue() (0017) returns the admin review queue: every
      // driver with a KYC row, with name and email, ordered pending
      // / needs_info first, then rejected, then approved. Gated
      // server-side on kyc.view or kyc.approve.
      kyc_queue: {
        Args: Record<string, never>
        Returns: Array<{
          driver_id: string
          first_name: string | null
          last_name: string | null
          email: string
          status: 'not_submitted' | 'pending' | 'approved' | 'rejected' | 'needs_info'
          submitted_at: string | null
        }>
      }
      // submit_kyc() (0020) performs the whole driver KYC submit
      // server-side: resolves the caller's own driver row, validates
      // the SSN and the ID photo, and upserts driver_kyc with
      // status 'pending'. Returns nothing. It exists because a
      // direct client upsert was refused with 42501 even though the
      // table policies are correct — the RPC runs as the database
      // owner and re-checks ownership inside.
      submit_kyc: {
        Args: {
          p_ssn: string
          p_id_document_id: string
          p_video_path: string
        }
        Returns: undefined
      }
      // save_kyc_details() (0023) saves the rebuilt-KYC details:
      // communications email, licence "State issued", electronic
      // signature, document signatures, NDA acceptance and the
      // back-of-licence photo link. It updates ONLY those seven
      // columns — never status or any review field — and only
      // while the KYC row is still 'pending'. A null argument
      // never wipes a value already stored. Returns nothing.
      save_kyc_details: {
        Args: {
          p_comms_email: string | null
          p_licence_state_issued: string | null
          p_electronic_signature: string | null
          p_document_signatures: Json | null
          p_nda_accepted: boolean | null
          p_licence_back_document_id: string | null
        }
        Returns: undefined
      }
      // decide_kyc() (0021, updated by 0022) performs the whole KYC
      // decision server-side: updates the driver_kyc row, writes
      // the audit row, and — when approving — puts
      // driver_profiles on the waitlist ('waitlisted') in the same
      // transaction. It exists because a direct client UPDATE of
      // driver_kyc silently changed zero rows (reproduced live
      // 2026-12-07), so the follow-on profile update failed
      // migration 0018's gate. Returns {"kyc_status",
      // "driver_status"} so the caller can confirm both halves
      // landed.
      decide_kyc: {
        Args: {
          p_driver_id: string
          p_decision: 'approved' | 'rejected' | 'needs_info'
          p_reason: string | null
        }
        Returns: {
          kyc_status: string
          driver_status: string | null
        }
      }
      // set_kyc_admin_message() (0024) writes the admin's
      // free-text message on a driver's KYC record server-side:
      // checks kyc.approve inside, updates admin_message, raises
      // when no row was written, and writes one 'kyc.message'
      // audit row — atomically. It exists because the old direct
      // client UPDATE silently changed zero rows with no error
      // and still reported "Message saved". Returns
      // {"admin_message": ...} so the caller can confirm the
      // stored value matches what was sent. An empty message
      // clears the stored one.
      set_kyc_admin_message: {
        Args: {
          p_driver_id: string
          p_message: string | null
        }
        Returns: {
          admin_message: string | null
        }
      }
      // approve_from_waitlist() (0022) removes a driver from the
      // waitlist and opens the portal: flips a 'waitlisted' driver
      // to 'approved' (approved_at / approved_by set) and writes
      // one 'driver.approve' audit row. Refuses unless the driver
      // is currently waitlisted. Returns {"driver_status"}.
      approve_from_waitlist: {
        Args: { p_driver_id: string }
        Returns: { driver_status: string }
      }
      // create_admin_driver() (0025) creates a whole driver
      // account server-side for an admin-created driver: the Auth
      // user (password hashed with pgcrypto crypt, bcrypt — the
      // plain password is never stored), the profiles row and the
      // driver_profiles row with status 'approved' and
      // kyc_exempt = true, plus one 'driver.create' audit row.
      // The driver skips KYC and the waitlist and goes straight to
      // the portal. The caller passes the new Auth user id (so it
      // can upload the profile picture into that driver's folder
      // first) and the picture's storage path, or null. Returns
      // {"user_id", "driver_id", "email"}.
      create_admin_driver: {
        Args: {
          p_user_id: string
          p_first_name: string
          p_last_name: string
          p_email: string
          p_phone: string
          p_postal_code: string
          p_location: string
          p_profile_picture_path: string | null
          p_password: string
        }
        Returns: {
          user_id: string
          driver_id: string
          email: string
        }
      }
    }
    Enums: Record<string, never>
  }
}
