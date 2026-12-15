-- Migration 0021 — KYC decision as a server-side function.
--
-- *** NOT APPLIED LIVE — needs the database password (one-time
-- use) or the Supabase dashboard SQL editor. Apply BEFORE deploying
-- the client code that calls decide_kyc(); until it is applied the
-- client reports "Identity verification decisions are not set up
-- yet — migration 0021 has not been applied to the database."
--
-- Why this exists — the KYC approval could not be completed from
-- the admin panel (reproduced live 2026-12-07, driver jewel
-- gobrum, driver_kyc row stuck at 'pending'):
--
-- * reviewKyc() updated driver_kyc directly through PostgREST.
--   That UPDATE silently changed ZERO rows — no error came back,
--   so the code carried on, wrote a kyc.approve audit row from
--   client-side intended values ("pending → approved", misleading),
--   and then the follow-on driver_profiles update failed migration
--   0018's gate ("a profile may only move to 'approved' once its
--   KYC is approved") because the KYC row was still 'pending'.
--   Proof the KYC update never persisted: the queue (kyc_queue()
--   RPC) and the detail page (masked_kyc() RPC) still showed
--   "Pending review" after every attempt.
--
-- * This is the same class of failure as the Dec 5 KYC-submit
--   problem, fixed by migration 0020: a direct table write that
--   depends on the table's RLS policies behaving for the caller.
--   The fix is the same pattern — move the write into a
--   SECURITY DEFINER function that bypasses RLS and enforces the
--   permission check inside.
--
-- What decide_kyc() does, atomically in one transaction:
-- * Checks has_permission('kyc.approve'), and 'drivers.approve'
--   too when the decision is 'approved' — plain-language errors
--   when the caller lacks either.
-- * Requires a non-empty reason for 'rejected' / 'needs_info'.
-- * Refuses decisions other than 'approved' / 'rejected' /
--   'needs_info' ('pending' / 'not_submitted' are not decisions).
-- * Raises when no driver_kyc row exists for the driver.
-- * When the row already has the decision: 'approved' still
--   makes sure the driver_profiles row is 'approved' (self-healing
--   for the interrupted attempts — jewel gobrum's KYC is already
--   "approved" in the audit log but the profile is not); any
--   other already-decided row raises instead of deciding twice.
-- * Updates driver_kyc (status, reviewed_by = auth.uid(),
--   reviewed_at = now(), review_note) and writes one audit row
--   (kyc.approve / kyc.reject / kyc.request_info) with the old
--   and new status and the reason — never the SSN.
-- * When approving, updates driver_profiles in the same
--   transaction (status 'approved', approved_at = now(),
--   approved_by = auth.uid(), rejection/suspension reasons
--   cleared) and writes one 'driver.approve' audit row — but only
--   when the profile is pending / under_review / rejected; a
--   suspended or deactivated driver is left alone, and an
--   already-approved profile is a no-op.
--
-- Migration 0018's gate trigger still fires on the profile update
-- (triggers fire under SECURITY DEFINER too) and sees the KYC row
-- already set to 'approved' in this same transaction, so it
-- passes. The 0004/0005 permission guards also fire and pass,
-- because auth.uid() is still the caller's JWT user inside a
-- SECURITY DEFINER function.
--
-- Returns json: {"kyc_status": ..., "driver_status": ...} so the
-- caller can confirm both halves landed.

begin;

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
    -- the KYC decision but before the driver approval); any other
    -- repeated decision is refused.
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
  -- KYC approves the driver in the same transaction.
  select status::text into v_profile_status
  from public.driver_profiles
  where id = p_driver_id;

  if p_decision = 'approved'
    and v_profile_status in ('pending', 'under_review', 'rejected')
  then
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
      jsonb_build_object('status', v_profile_status),
      jsonb_build_object('status', 'approved'),
      null
    );
    v_new_driver_status := 'approved';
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

commit;
