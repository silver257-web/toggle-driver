-- Migration 0024 — admin-message guard + server-side message write.
--
-- APPLIED LIVE 2026-12-09 (verified: guard mentions admin_message,
-- set_kyc_admin_message exists, SECURITY DEFINER, checks kyc.approve,
-- raises when no row written, writes kyc.message audit; driver_kyc
-- rows unchanged at 3). Apply BEFORE deploying the client code that
-- calls set_kyc_admin_message() — done.
--
-- Two changes:
-- * The guard trigger lost its admin_message protection: migration
--   0019 added admin_message to guard_kyc_driver_update()'s
--   review-field check, but migration 0020 rewrote the guard from
--   scratch and dropped it, so the live guard is the 0020 version.
--   Combined with the driver_kyc_update_own RLS policy (the owning
--   driver may UPDATE their own driver_kyc row), a driver could
--   overwrite or clear admin_message through a direct API call and
--   neither RLS nor the guard would stop it. The check is restored
--   here, following the same pattern 0020 uses for review_note: a
--   non-admin may never change admin_message at all (no driver
--   flow writes it — submit_kyc() and save_kyc_details() never
--   touch the column — so there is no resubmit case that needs
--   the clearing allowance reviewed_by / reviewed_at have).
-- * New SECURITY DEFINER function set_kyc_admin_message(
--   p_driver_id, p_message): the whole message write in one
--   server-side call, same pattern as decide_kyc() (0021). It
--   checks has_permission('kyc.approve') inside, requires a
--   driver_kyc row to exist, updates admin_message, raises when
--   no row was written, and writes one 'kyc.message' audit row
--   with the old and new message — atomically. That replaces the
--   direct client UPDATE in setKycAdminMessage(), which silently
--   changed zero rows with no error and still reported
--   "Message saved". The function returns {"admin_message": ...}
--   so the caller can confirm the stored value matches what was
--   sent. An empty message clears the stored one.
--
-- What it does NOT change:
-- * No new permission name: writing the message needs the
--   existing kyc.approve (checked client-side first, then
--   server-side inside the function). Reading it needs the
--   existing masked_kyc() gate.
-- * No change to the review decisions, the audit rows they write,
--   or the KYC submit flow.

begin;

-- Idempotent: 0019 added the column, but its header still says
-- NOT APPLIED LIVE; this makes 0024 self-sufficient either way.
alter table public.driver_kyc
  add column if not exists admin_message text;

-- 1. Guard: restore the admin_message protection 0019 added and
-- 0020 dropped when it rewrote the guard from scratch.
create or replace function public.guard_kyc_driver_update()
returns trigger
language plpgsql
as $$
begin
  if not public.is_admin() then
    if new.status is distinct from 'pending' then
      raise exception 'Only a reviewer can change a KYC decision. Resubmitting sets the status to pending.';
    end if;
    -- Clearing the review fields (setting them to null) is part of
    -- a resubmit; only SETTING them to a value is forbidden.
    -- admin_message is never written by a driver flow, so any
    -- change to it by a non-admin is forbidden (same strict check
    -- 0020 uses for review_note).
    if (new.reviewed_by is not null
        and new.reviewed_by is distinct from old.reviewed_by)
      or (new.reviewed_at is not null
        and new.reviewed_at is distinct from old.reviewed_at)
      or new.review_note is distinct from old.review_note
      or new.admin_message is distinct from old.admin_message
    then
      raise exception 'Only a reviewer can change KYC review fields.';
    end if;
  end if;
  return new;
end;
$$;

-- 2. Server-side admin message write.
create or replace function public.set_kyc_admin_message(
  p_driver_id uuid,
  p_message text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old_message text;
  v_new_message text := nullif(btrim(coalesce(p_message, '')), '');
begin
  if not public.has_permission('kyc.approve') then
    raise exception 'You do not have permission to write a message to a driver. Ask a Super Admin to grant it to your role.';
  end if;

  select admin_message into v_old_message
  from public.driver_kyc
  where driver_id = p_driver_id;
  if not found then
    raise exception 'No identity verification has been submitted for this driver.';
  end if;

  update public.driver_kyc
  set admin_message = v_new_message
  where driver_id = p_driver_id;
  if not found then
    raise exception 'The message could not be saved — no identity verification was found for this driver.';
  end if;

  perform public.audit_action(
    'kyc.message',
    'driver_kyc',
    p_driver_id,
    jsonb_build_object('admin_message', v_old_message),
    jsonb_build_object('admin_message', v_new_message),
    null
  );

  return jsonb_build_object('admin_message', v_new_message);
end;
$$;

revoke execute on function public.set_kyc_admin_message(uuid, text) from anon;
grant execute on function public.set_kyc_admin_message(uuid, text) to authenticated;

commit;
