-- Migration 0009 — public Contact form messages (Stage 12 fix, F1).
--
-- NOT APPLIED LIVE. Apply with migrations 0010–0016 as one batch,
-- in the Supabase dashboard SQL editor (see docs/BACKEND.md,
-- "Applying the migrations").
--
-- Purpose: the public Contact form (src/pages/Contact.tsx) currently
-- only sets local state and tells the visitor "Thanks — your message
-- has been received", while the message itself is discarded — there
-- is no table and no endpoint for it (Stage 12 live test F1.1/F1.2).
-- This migration adds the table the form submits to, so a message is
-- stored where a support admin can act on it.
--
-- What it changes:
-- * New table public.contact_messages: id, name, email, message,
--   created_at, plus is_read (default false) and resolved_at /
--   resolved_by (nullable) for admin triage.
-- * RLS enabled. Policies: anyone (anon or signed-in) may INSERT a
--   message that passes the non-empty / looks-like-an-email checks;
--   only admins (is_admin()) may SELECT or UPDATE rows; there is NO
--   DELETE policy and NO SELECT policy for anon — a visitor can send
--   a message but can never list messages.
--
-- What it does NOT change:
-- * No existing table, policy, trigger or function.
-- * No audit rows are written for a public submission: the submit is
--   unauthenticated, so audit_action() (which records auth.uid())
--   cannot attribute it. Triage actions (mark read / resolve) are
--   audited by the data layer instead (src/lib/contactData.ts).

begin;

create table public.contact_messages (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text not null,
  message text not null,
  is_read boolean not null default false,
  resolved_at timestamptz,
  resolved_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint contact_messages_non_empty_check check (
    length(btrim(name)) > 0
    and length(btrim(email)) > 0
    and position('@' in email) > 1
    and length(btrim(message)) > 0
  )
);
create index contact_messages_created_at_idx
  on public.contact_messages (created_at desc);

alter table public.contact_messages enable row level security;

-- Anyone may send a message (the form is public and unauthenticated).
-- The CHECK constraint above is the only gate: no empty fields, and
-- the email must contain an '@' after the first character.
create policy "contact_messages_insert_anyone"
  on public.contact_messages for insert
  with check (true);

-- Only admins may read or triage messages. No DELETE policy:
-- messages are retained.
create policy "contact_messages_select_admin"
  on public.contact_messages for select
  using (public.is_admin());

create policy "contact_messages_update_admin"
  on public.contact_messages for update
  using (public.is_admin())
  with check (public.is_admin());

commit;
