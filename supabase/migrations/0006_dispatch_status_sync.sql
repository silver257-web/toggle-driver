-- Stage 7 proposal — migration 0006_dispatch_status_sync.sql
--
-- *** PROPOSED / NOT YET APPLIED — DO NOT RUN YET. ***
--
-- Why this file exists: today NOTHING syncs deliveries.status
-- automatically. A driver accepting or declining an offer only
-- updates their delivery_assignments row; the delivery row stays
-- 'assigned' until an admin moves it, and there is no path back from
-- 'assigned' to 'awaiting_assignment' at all. Stage 7 works fully
-- without this migration — the Dispatch page derives the queue from
-- the latest assignment status, a declined offer shows the delivery
-- as "Declined — needs a new driver" in the UI sense, and
-- reassigning from an 'assigned' delivery works — but the delivery
-- row itself does not reflect what the driver did.
--
-- What this migration unlocks once applied:
--
-- * Automatic return-to-queue on decline: when a driver declines
--   their offer, the delivery moves assigned → awaiting_assignment,
--   so the delivery row itself is back in the queue state instead of
--   only looking that way in the Dispatch page.
-- * Automatic accepted sync: when a driver accepts, the delivery
--   moves assigned → accepted, so the delivery row matches the
--   assignment.
-- * Reassign from an 'accepted' delivery status: the extended
--   transition map adds accepted → assigned, so a delivery whose
--   driver accepted can be reassigned (the Stage 7 client rule that
--   refuses reassigning past 'assigned' can then be relaxed to
--   'accepted' as well — see docs/BACKEND.md, "What Stage 7 built").
-- * The sync trigger also moves awaiting_assignment → assigned when
--   a new 'offered' assignment is inserted, so the status move in
--   assignDelivery() becomes a safety net rather than the only path.
--
-- When to apply: after Ann approves it, in the Supabase dashboard SQL
-- editor, in the same way as migrations 0001–0004 (see
-- docs/BACKEND.md, "Applying the migrations"). Both parts ship in
-- this one file and must be applied together: the sync trigger's own
-- delivery updates (assigned → awaiting_assignment) only pass the
-- EXTENDED validate trigger in part (a). It changes no table, no
-- policy and no existing trigger other than replacing
-- validate_delivery_status_transition(); it does not touch the
-- drivers.approve guards from 0005.
--
-- After applying, verify from the Dispatch page with a test driver
-- account: decline an offer and confirm the delivery row is
-- 'awaiting_assignment'; accept an offer and confirm the delivery
-- row is 'accepted'. The Stage 7 client code needs no change to keep
-- working — it derives the queue from assignment status either way.

begin;

-- (a) Extended status transitions: exactly two additions over the
-- 0004 map — assigned → awaiting_assignment (a declined offer
-- returns the delivery to the queue) and accepted → assigned
-- (reassign after acceptance). Every other transition is unchanged.
create or replace function public.validate_delivery_status_transition()
returns trigger
language plpgsql
as $$
declare
  allowed boolean := false;
begin
  if old.status = new.status then
    return new;
  end if;

  allowed := case old.status
    when 'pending' then new.status in ('awaiting_assignment', 'cancelled')
    when 'awaiting_assignment' then new.status in ('assigned', 'cancelled')
    when 'assigned' then new.status in ('accepted', 'awaiting_assignment', 'cancelled')
    when 'accepted' then new.status in ('assigned', 'en_route_to_pickup', 'cancelled')
    when 'en_route_to_pickup' then new.status in ('arrived_at_pickup', 'cancelled')
    when 'arrived_at_pickup' then new.status in ('picked_up', 'cancelled')
    when 'picked_up' then new.status in ('in_transit', 'failed')
    when 'in_transit' then new.status in ('arrived_at_destination', 'failed')
    when 'arrived_at_destination' then new.status in ('delivered', 'failed')
    else false
  end;

  if not allowed then
    raise exception 'Invalid delivery status transition: % -> %', old.status, new.status;
  end if;
  return new;
end;
$$;

-- (b) Sync deliveries.status from assignment changes.
--
-- SECURITY DEFINER: the trigger runs the deliveries UPDATE as the
-- function owner, bypassing RLS — a Dispatch Manager has
-- dispatch.assign (which the assignment write needs) but NOT
-- deliveries.manage (which a direct deliveries UPDATE needs), and
-- the sync must still happen when they assign. The function only
-- ever moves a delivery along the three transitions listed below;
-- it never writes any other column.
--
-- The trigger's own delivery updates pass the EXTENDED validate
-- trigger from part (a): awaiting_assignment → assigned and
-- assigned → accepted were already allowed, and assigned →
-- awaiting_assignment is one of the two new transitions.
create or replace function public.sync_delivery_status_from_assignment()
returns trigger
language plpgsql
security definer
as $$
declare
  v_status public.delivery_status;
begin
  -- A new offer moves a queued delivery to 'assigned'. A new offer
  -- on a delivery that is already 'assigned' (a reassignment) needs
  -- no move.
  if TG_OP = 'INSERT' then
    if new.status = 'offered' then
      select status into v_status
        from public.deliveries
        where id = new.delivery_id;
      if v_status = 'awaiting_assignment' then
        update public.deliveries
          set status = 'assigned'
          where id = new.delivery_id;
      end if;
    end if;
    return new;
  end if;

  -- UPDATE: only a real status change can move the delivery.
  if new.status is not distinct from old.status then
    return new;
  end if;

  if new.status = 'accepted' then
    select status into v_status
      from public.deliveries
      where id = new.delivery_id;
    if v_status = 'assigned' then
      update public.deliveries
        set status = 'accepted'
        where id = new.delivery_id;
    end if;
  elsif new.status = 'declined' then
    select status into v_status
      from public.deliveries
      where id = new.delivery_id;
    if v_status = 'assigned' then
      update public.deliveries
        set status = 'awaiting_assignment'
        where id = new.delivery_id;
    end if;
  end if;
  -- 'reassigned' / 'completed' / 'cancelled' updates change nothing
  -- on the delivery row.
  return new;
end;
$$;

create trigger delivery_assignments_sync_delivery_status
  after insert or update on public.delivery_assignments
  for each row execute function public.sync_delivery_status_from_assignment();

commit;
