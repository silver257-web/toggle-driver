-- Migration 0022 — driver waitlist.
--
-- *** NOT APPLIED LIVE — file only. Apply it in the Supabase
-- dashboard (SQL editor): paste this whole file and run it. It
-- needs no password in chat. Do NOT wrap it in begin/commit
-- yourself: the ALTER TYPE below cannot run inside a transaction
-- block, and this file deliberately has none.
--
-- What changes, and why:
-- * Approving a KYC used to approve the driver straight into the
--   portal (migration 0021's decide_kyc()). From now on it puts
--   the driver on a WAITLIST instead: driver_profiles.status
--   becomes 'waitlisted', and the driver sees the "Waitlist" page
--   ("You're parked here for now. We'll notify you as soon as a
--   spot opens.") instead of the portal.
-- * A Super Admin then removes a driver from the waitlist with the
--   new approve_from_waitlist() RPC (called from the "Approve from
--   waitlist" button on the driver record): it flips a waitlisted
--   driver to 'approved', which is what opens the portal.
-- * Existing approved drivers are NOT touched: the migration moves
--   no existing row. Only KYC approvals made after it is applied
--   land on the waitlist.
--
-- Deploy order (safe either way, but this order is cleanest):
-- * Deploy the app code FIRST, then apply this migration. Before
--   the migration, decide_kyc() is still the old version, so KYC
--   approvals keep approving drivers straight into the portal and
--   the waitlist page simply never appears; the admin "Approve
--   from waitlist" button reports plainly that the waitlist setup
--   has not been applied yet. Nothing fails silently.
-- * If the migration is applied BEFORE the code deploys, a newly
--   waitlisted driver briefly sees the old "We're reviewing your
--   info..." page (the old code has no 'waitlisted' case and falls
--   back to under-review) — still Home-only, still no portal
--   access, just the wrong words for a short window. Apply the
--   migration and deploy together, or code first.
--
-- What this file does:
-- * Adds 'waitlisted' to the driver_status enum (plain
--   statement — see the note at step 1 about re-running).
-- * Replaces decide_kyc() (migration 0021): a KYC approval now
--   sets the driver profile to 'waitlisted' (audit action
--   'driver.waitlist') instead of 'approved'. Rejection and
--   needs-info are unchanged. The self-healing path (KYC already
--   approved, profile still pending / under_review / rejected)
--   also lands the driver on the waitlist; an already-approved
--   profile is still left alone.
-- * Adds approve_from_waitlist(p_driver_id): SECURITY DEFINER,
--   checks drivers.approve inside, refuses unless the driver is
--   currently 'waitlisted', flips them to 'approved' (approved_at
--   / approved_by set, rejection/suspension reasons cleared) and
--   writes one 'driver.approve' audit row. Migration 0018's gate
--   still fires on the move to 'approved' and passes, because a
--   waitlisted driver's KYC is approved by construction. Returns
--   json: {"driver_status": "approved"}.
--
-- No email is sent by either function. The waitlist page promises
-- "We'll notify you as soon as a spot opens" and the review page
-- promises a decision email — neither notification exists yet; that
-- is a separate follow-up (Resend is already wired for dispatch
-- and offer emails).

-- 1. New status value.
--
-- This MUST stay a plain standalone statement: ALTER TYPE ...
-- ADD VALUE cannot run inside a transaction block, inside a DO
-- block, or inside a function. Do not wrap it, and do not add
-- begin/commit around this file.
--
-- If the file is ever run twice (for example after a partial
-- failure), this line will error with 'already exists' — that is
-- expected and safe: skip this one line and run the rest, which is
-- all CREATE OR REPLACE and therefore idempotent.
alter type driver_status add value 'waitlisted';

-- 2. KYC approval now waitlists the driver instead of approving them.
create or replace function public.decide_kyc(
  p_driver_id uuid,
  p_decision kyc_status,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old_status kyc_status;
  v_profile_status text;
  v_new_driver_status text;
  v_action text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if not public.has_permission('kyc.approve') then
    raise exception 'You do not have permission to review identity verification. Ask a Super Admin to grant it to your role.';
  end if;
  if p_decision = 'approved' and not public.has_permission('drivers.approve') then
    raise exception 'You do not have the drivers.approve permission. Ask a Super Admin to grant it to your role.';
  end if;

  if p_decision is null or p_decision not in ('approved', 'rejected', 'needs_info') then
    raise exception 'That is not a review decision. Approve, reject, or ask for more information.';
  end if;

  if p_decision = 'rejected' and v_reason is null then
    raise exception 'A reason is required to reject an identity verification.';
  end if;
  if p_decision = 'needs_info' and v_reason is null then
    raise exception 'A reason is required to ask for more information.';
  end if;

  select status into v_old_status
  from public.driver_kyc
  where driver_id = p_driver_id;
  if v_old_status is null then
    raise exception 'No identity verification has been submitted for this driver.';
  end if;

  v_action := case p_decision
    when 'approved' then 'kyc.approve'
    when 'rejected' then 'kyc.reject'
    when 'needs_info' then 'kyc.request_info'
  end;

  if v_old_status = p_decision then
    -- Already decided. Approving again only heals the driver
    -- record (an earlier approval may have been interrupted after
    -- the KYC decision but before the driver was waitlisted); any
    -- other repeated decision is refused.
    if p_decision <> 'approved' then
      raise exception 'This identity verification has already been decided.';
    end if;
  else
    update public.driver_kyc
    set status = p_decision,
        reviewed_by = auth.uid(),
        reviewed_at = now(),
        review_note = v_reason
    where driver_id = p_driver_id;

    perform public.audit_action(
      v_action,
      'driver_kyc',
      p_driver_id,
      jsonb_build_object('status', v_old_status),
      jsonb_build_object('status', p_decision),
      v_reason
    );
  end if;

  -- The driver profile follows the KYC decision: approving the
  -- KYC puts the driver on the waitlist in the same transaction.
  -- A Super Admin then approves them from the waitlist
  -- (approve_from_waitlist below), which is what opens the portal.
  select status::text into v_profile_status
  from public.driver_profiles
  where id = p_driver_id;

  if p_decision = 'approved'
    and v_profile_status in ('pending', 'under_review', 'rejected')
  then
    update public.driver_profiles
    set status = 'waitlisted',
        rejection_reason = null,
        suspension_reason = null
    where id = p_driver_id;

    perform public.audit_action(
      'driver.waitlist',
      'driver_profiles',
      p_driver_id,
      jsonb_build_object('status', v_profile_status),
      jsonb_build_object('status', 'waitlisted'),
      null
    );
    v_new_driver_status := 'waitlisted';
  elsif p_decision = 'approved' and v_profile_status = 'waitlisted' then
    -- Already waitlisted (e.g. an interrupted earlier approval):
    -- nothing to move.
    v_new_driver_status := 'waitlisted';
  else
    v_new_driver_status := v_profile_status;
  end if;

  return jsonb_build_object(
    'kyc_status', p_decision::text,
    'driver_status', v_new_driver_status
  );
end;
$$;

revoke execute on function public.decide_kyc(uuid, kyc_status, text) from anon;
grant execute on function public.decide_kyc(uuid, kyc_status, text) to authenticated;

-- 3. Remove a driver from the waitlist and open the portal.
create or replace function public.approve_from_waitlist(
  p_driver_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile_status text;
begin
  if not public.has_permission('drivers.approve') then
    raise exception 'You do not have the drivers.approve permission. Ask a Super Admin to grant it to your role.';
  end if;

  select status::text into v_profile_status
  from public.driver_profiles
  where id = p_driver_id;
  if v_profile_status is null then
    raise exception 'No driver record was found for this driver.';
  end if;

  if v_profile_status <> 'waitlisted' then
    raise exception 'This driver is not on the waitlist.';
  end if;

  -- Migration 0018's gate fires on this move to 'approved' and
  -- passes: a waitlisted driver's KYC is approved by construction
  -- (only decide_kyc() can put a driver on the waitlist).
  update public.driver_profiles
  set status = 'approved',
      approved_at = now(),
      approved_by = auth.uid(),
      rejection_reason = null,
      suspension_reason = null
  where id = p_driver_id;

  perform public.audit_action(
    'driver.approve',
    'driver_profiles',
    p_driver_id,
    jsonb_build_object('status', 'waitlisted'),
    jsonb_build_object('status', 'approved'),
    null
  );

  return jsonb_build_object('driver_status', 'approved');
end;
$$;

revoke execute on function public.approve_from_waitlist(uuid) from anon;
grant execute on function public.approve_from_waitlist(uuid) to authenticated;
