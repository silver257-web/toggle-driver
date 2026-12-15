-- Migration 0008 — admin-only internal notes on support tickets.
--
-- NOT APPLIED LIVE. Do not apply without Ann's direction.
--
-- The gap: support_tickets / support_messages (0001) have nowhere to
-- hold notes that admins can see but drivers cannot. Writing a note
-- into support_messages would show it to the driver, so Stage 11
-- adds a separate table instead. The client (src/lib/supportData.ts)
-- detects the missing table and reports it instead of failing.
--
-- RLS: admins only, for select and insert. There is no UPDATE or
-- DELETE policy — notes are append-only, like the audit log. Drivers
-- have no policy at all on this table, so they cannot read, write or
-- even list notes.

begin;

create table public.support_ticket_notes (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.support_tickets (id) on delete cascade,
  author_id uuid not null references public.profiles (id) on delete cascade,
  body text not null,
  created_at timestamptz not null default now()
);
create index support_ticket_notes_ticket_id_idx
  on public.support_ticket_notes (ticket_id, created_at);

alter table public.support_ticket_notes enable row level security;

create policy "support_ticket_notes_select_admin"
  on public.support_ticket_notes for select
  using (public.is_admin());

create policy "support_ticket_notes_insert_admin"
  on public.support_ticket_notes for insert
  with check (public.is_admin() and author_id = auth.uid());

commit;
