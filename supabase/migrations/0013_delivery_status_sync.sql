-- Migration 0013 — sync deliveries.status from driver progress
-- events (Stage 12 fix, GAP-delivered — highest priority).
--
-- NOT APPLIED LIVE. Apply with migrations 0009–0012 and 0014–0016
-- as one batch, in the Supabase dashboard SQL editor (see
-- docs/BACKEND.md, "Applying the migrations").
--
-- Purpose: NOTHING in the shipped UI could ever make a delivery
-- 'delivered'. Driver progress events (logDeliveryEvent) never moved
-- deliveries.status by design, and no admin control advanced the
-- progress statuses — so listUnrecordedDeliveries,
-- recordDeliveryEarnings and approveDelivery were all unreachable
-- through the UI and the whole earnings → payout chain was dead.
-- The only path was a direct admin API status walk. This migration
-- closes the gap server-side, in the exact pattern of the 0006
-- dispatch sync trigger (SECURITY DEFINER function, AFTER trigger).
--
-- What it changes:
-- * New trigger "delivery_events_sync_delivery_status" (AFTER INSERT
--   on public.delivery_events): when a driver logs a progress event,
--   the delivery's status follows the latest event.
--
-- Transition map (in the comment and in the function):
--   en_route_to_pickup     -> en_route_to_pickup
--   arrived_at_pickup      -> arrived_at_pickup
--   picked_up              -> picked_up
--   in_transit             -> in_transit
--   arrived_at_destination -> arrived_at_destination
--   delivered              -> delivered
--   failed                 -> failed, but ONLY from picked_up /
--                              in_transit / arrived_at_destination
--                              (the 0004/0006 transition map allows
--                              failed from those three steps only).
--   Any other event_type    -> no-op (not a progress event).
--
-- Safety rules (all enforced in the function):
-- * Corrections are no-ops: a row with is_correction = true fixes
--   the event record only and never moves deliveries.status (same
--   scope limit as createCorrection in src/lib/trackingData.ts —
--   an admin moves the delivery from Delivery Management instead).
-- * Never move a terminal delivery: delivered / failed / cancelled
--   never move again.
-- * Never move backwards: the status only advances along the
--   forward chain below. An event for an earlier step than the
--   delivery's current status is ignored.
-- * Only the newest event moves the delivery: if a newer
--   non-correction event already exists for the delivery, this
--   insert is ignored (a late or out-of-order event cannot drag
--   the status backwards).
-- * Skipped steps are walked, not jumped: the function moves the
--   status one allowed step at a time along the forward chain, so
--   every intermediate update passes the validate trigger in
--   0004/0006 (which forbids jumping, e.g. accepted → picked_up).
--   A driver who logs 'picked_up' while the delivery is still
--   'accepted' therefore ends at 'picked_up' via the allowed
--   intermediate steps, not via a rejected jump.
--
-- Forward chain used by the walk (each step is allowed by the
-- 0006-extended validate trigger):
--   pending -> awaiting_assignment -> assigned -> accepted
--   -> en_route_to_pickup -> arrived_at_pickup -> picked_up
--   -> in_transit -> arrived_at_destination -> delivered.
--
-- What it does NOT change:
-- * The 0004/0006 validate trigger is untouched.
-- * The 0006 assignment sync trigger is untouched (accept/decline
--   still move assigned <-> accepted / awaiting_assignment).
-- * The trigger writes no audit rows and no events of its own.
-- * Driver event inserts keep working exactly as before — the
--   trigger only adds the status move. If the status move itself
--   fails, the event insert fails with it (same transaction), so a
--   progress step is never half-recorded.

begin;

create or replace function public.sync_delivery_status_from_event()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_current public.delivery_status;
  v_target public.delivery_status;
  v_next public.delivery_status;
  v_next_ordinal integer := 0;
  v_target_ordinal integer := 0;
  v_steps integer := 0;
begin
  -- Corrections fix the record only; they never move the delivery.
  if coalesce(new.is_correction, false) then
    return new;
  end if;

  -- Derive the target status from the event. status_after is what
  -- logDeliveryEvent() writes (event_type carries the same value);
  -- fall back to event_type when status_after is null.
  v_target := new.status_after;
  if v_target is null then
    v_target := case new.event_type
      when 'en_route_to_pickup' then 'en_route_to_pickup'::public.delivery_status
      when 'arrived_at_pickup' then 'arrived_at_pickup'::public.delivery_status
      when 'picked_up' then 'picked_up'::public.delivery_status
      when 'in_transit' then 'in_transit'::public.delivery_status
      when 'arrived_at_destination' then 'arrived_at_destination'::public.delivery_status
      when 'delivered' then 'delivered'::public.delivery_status
      when 'failed' then 'failed'::public.delivery_status
      else null
    end;
  end if;

  -- Not a progress event: nothing to sync.
  if v_target is null then
    return new;
  end if;

  select status into v_current
    from public.deliveries
    where id = new.delivery_id;
  if v_current is null then
    return new;
  end if;

  -- Never move a terminal delivery.
  if v_current in ('delivered', 'failed', 'cancelled') then
    return new;
  end if;

  -- Only the newest event moves the delivery: a newer
  -- non-correction event already recorded wins over this one.
  if exists (
    select 1
    from public.delivery_events e
    where e.delivery_id = new.delivery_id
      and coalesce(e.is_correction, false) = false
      and e.id <> new.id
      and e.created_at > new.created_at
  ) then
    return new;
  end if;

  -- 'failed' is only allowed from the three in-progress steps the
  -- transition map allows it from. From any earlier step the event
  -- is recorded but the status stays for an admin to move.
  if v_target = 'failed' then
    if v_current in ('picked_up', 'in_transit', 'arrived_at_destination') then
      update public.deliveries
        set status = 'failed'
        where id = new.delivery_id;
    end if;
    return new;
  end if;

  -- Forward-only walk along the allowed chain. Each single step
  -- passes the validate trigger; the loop is bounded so a bad map
  -- can never spin.
  while v_current <> v_target and v_steps < 12 loop
    v_next := case v_current
      when 'pending' then 'awaiting_assignment'::public.delivery_status
      when 'awaiting_assignment' then 'assigned'::public.delivery_status
      when 'assigned' then 'accepted'::public.delivery_status
      when 'accepted' then 'en_route_to_pickup'::public.delivery_status
      when 'en_route_to_pickup' then 'arrived_at_pickup'::public.delivery_status
      when 'arrived_at_pickup' then 'picked_up'::public.delivery_status
      when 'picked_up' then 'in_transit'::public.delivery_status
      when 'in_transit' then 'arrived_at_destination'::public.delivery_status
      when 'arrived_at_destination' then 'delivered'::public.delivery_status
      else null
    end;
    if v_next is null then
      return new;
    end if;
    -- Stop once the walk would pass the target (target is behind
    -- the current status): never move backwards. The ordinals are
    -- computed into variables first — a bare CASE expression is
    -- not a valid IF-condition operand in PL/pgSQL.
    v_next_ordinal := case v_next
      when 'awaiting_assignment' then 1
      when 'assigned' then 2
      when 'accepted' then 3
      when 'en_route_to_pickup' then 4
      when 'arrived_at_pickup' then 5
      when 'picked_up' then 6
      when 'in_transit' then 7
      when 'arrived_at_destination' then 8
      when 'delivered' then 9
      else 0
    end;
    v_target_ordinal := case v_target
      when 'awaiting_assignment' then 1
      when 'assigned' then 2
      when 'accepted' then 3
      when 'en_route_to_pickup' then 4
      when 'arrived_at_pickup' then 5
      when 'picked_up' then 6
      when 'in_transit' then 7
      when 'arrived_at_destination' then 8
      when 'delivered' then 9
      else 0
    end;
    if v_next_ordinal > v_target_ordinal then
      return new;
    end if;
    update public.deliveries
      set status = v_next
      where id = new.delivery_id;
    v_current := v_next;
    v_steps := v_steps + 1;
  end loop;

  return new;
end;
$$;

create trigger delivery_events_sync_delivery_status
  after insert on public.delivery_events
  for each row execute function public.sync_delivery_status_from_event();

commit;
