-- Migration 0010 — audit log inserts are admin-only (Stage 12 fix, F6).
--
-- NOT APPLIED LIVE. Apply with migrations 0009 and 0011–0016 as one
-- batch, in the Supabase dashboard SQL editor (see docs/BACKEND.md,
-- "Applying the migrations").
--
-- Purpose: the 0002 policy "audit_logs_insert_own_action" only
-- checks actor_id = auth.uid(), so ANY signed-in user could insert
-- arbitrary audit rows. Stage 12 proved it live: a plain driver
-- inserted a forged row (action TEST-fake-audit-probe) that an admin
-- then read as indistinguishable from a real audit row. The forged
-- row pollutes the audit trail the admin relies on.
--
-- What it changes:
-- * DROPS the old policy "audit_logs_insert_own_action".
-- * Adds "audit_logs_insert_admin_only": INSERT is allowed only
--   when is_admin() (the caller holds an active admin_roles row).
--   The service role bypasses RLS anyway, so server-side writers
--   are unaffected.
--
-- What it does NOT change:
-- * audit_action() (0004) keeps working: it is SECURITY DEFINER, so
--   it bypasses RLS and inserts with actor_id = auth.uid()
--   server-side. Every data-layer writeAudit() call goes through
--   it, and every one of those callers is an admin.
-- * Append-only guarantees are untouched: there is still NO UPDATE
--   or DELETE policy on audit_logs for anyone.
-- * The admin SELECT policy ("audit_logs_select_admin") is unchanged.

begin;

drop policy if exists "audit_logs_insert_own_action"
  on public.audit_logs;

-- Only admins may insert audit rows. A driver (or any non-admin
-- signed-in user) can no longer forge audit entries.
create policy "audit_logs_insert_admin_only"
  on public.audit_logs for insert
  with check (public.is_admin());

commit;
