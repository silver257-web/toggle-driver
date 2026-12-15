-- Stage 2 migration 0004 — functions and triggers
-- Apply after 0003_storage.sql, in the Supabase dashboard SQL editor.
--
-- * updated_at maintenance on every mutable table.
-- * Delivery status transition validation (brief section 3): a delivery
--   may only move along the defined workflow, and cancelled/delivered/
--   failed are terminal.
-- * Column-level guards RLS cannot express: non-admins may not change
--   approval status / review outcomes / roles / notification content /
--   assignment ownership. Admins (is_admin()) bypass these guards.
-- * Audit helper: audit_action() lets server-side code and later
--   triggers record an audit_logs row in one call.

begin;

-- ------------------------------------------------------------- updated_at ----

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();
create trigger driver_profiles_set_updated_at
  before update on public.driver_profiles
  for each row execute function public.set_updated_at();
create trigger driver_documents_set_updated_at
  before update on public.driver_documents
  for each row execute function public.set_updated_at();
create trigger driver_vehicles_set_updated_at
  before update on public.driver_vehicles
  for each row execute function public.set_updated_at();
create trigger driver_availability_set_updated_at
  before update on public.driver_availability
  for each row execute function public.set_updated_at();
create trigger deliveries_set_updated_at
  before update on public.deliveries
  for each row execute function public.set_updated_at();
create trigger delivery_assignments_set_updated_at
  before update on public.delivery_assignments
  for each row execute function public.set_updated_at();
create trigger payouts_set_updated_at
  before update on public.payouts
  for each row execute function public.set_updated_at();
create trigger driver_offers_set_updated_at
  before update on public.driver_offers
  for each row execute function public.set_updated_at();
create trigger offer_responses_set_updated_at
  before update on public.offer_responses
  for each row execute function public.set_updated_at();
create trigger support_tickets_set_updated_at
  before update on public.support_tickets
  for each row execute function public.set_updated_at();

-- -------------------------------------------------- delivery status workflow --

-- Valid next statuses for each current status (brief section 3).
-- Terminal states (delivered, failed, cancelled) have no outgoing move.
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
    when 'assigned' then new.status in ('accepted', 'cancelled')
    when 'accepted' then new.status in ('en_route_to_pickup', 'cancelled')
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

create trigger deliveries_validate_status_transition
  before update of status on public.deliveries
  for each row execute function public.validate_delivery_status_transition();

-- ------------------------------------------------------- column-level guards --

-- Drivers may not change their own approval outcome. Admins may.
create or replace function public.guard_driver_profile_approval()
returns trigger
language plpgsql
as $$
begin
  if public.is_admin() then
    return new;
  end if;
  if new.status is distinct from old.status
    or new.approved_at is distinct from old.approved_at
    or new.approved_by is distinct from old.approved_by
    or new.rejection_reason is distinct from old.rejection_reason
    or new.suspended_at is distinct from old.suspended_at
    or new.suspension_reason is distinct from old.suspension_reason
  then
    raise exception 'Only an administrator may change driver approval status';
  end if;
  return new;
end;
$$;

create trigger driver_profiles_guard_approval
  before update on public.driver_profiles
  for each row execute function public.guard_driver_profile_approval();

-- Only admins may change the application role on a profile.
create or replace function public.guard_profile_role()
returns trigger
language plpgsql
as $$
begin
  if public.is_admin() then
    return new;
  end if;
  if new.role is distinct from old.role then
    raise exception 'Only an administrator may change a user role';
  end if;
  return new;
end;
$$;

create trigger profiles_guard_role
  before update on public.profiles
  for each row execute function public.guard_profile_role();

-- Drivers may not change a document's review outcome, only re-upload it.
create or replace function public.guard_document_review()
returns trigger
language plpgsql
as $$
begin
  if public.is_admin() then
    return new;
  end if;
  if new.status is distinct from old.status
    or new.reviewed_by is distinct from old.reviewed_by
    or new.reviewed_at is distinct from old.reviewed_at
    or new.review_note is distinct from old.review_note
  then
    raise exception 'Only an administrator may change a document review outcome';
  end if;
  return new;
end;
$$;

create trigger driver_documents_guard_review
  before update on public.driver_documents
  for each row execute function public.guard_document_review();

-- Drivers answering an assignment may only change its response fields.
create or replace function public.guard_assignment_response()
returns trigger
language plpgsql
as $$
begin
  if public.is_admin() then
    return new;
  end if;
  if new.delivery_id is distinct from old.delivery_id
    or new.driver_id is distinct from old.driver_id
    or new.assigned_by is distinct from old.assigned_by
    or new.assigned_at is distinct from old.assigned_at
    or new.reassignment_reason is distinct from old.reassignment_reason
    or new.previous_assignment_id is distinct from old.previous_assignment_id
  then
    raise exception 'Drivers may only accept or decline their own assignment';
  end if;
  return new;
end;
$$;

create trigger delivery_assignments_guard_response
  before update on public.delivery_assignments
  for each row execute function public.guard_assignment_response();

-- Drivers may only mark their own notifications read, not rewrite them.
create or replace function public.guard_notification_content()
returns trigger
language plpgsql
as $$
begin
  if public.is_admin() then
    return new;
  end if;
  if new.user_id is distinct from old.user_id
    or new.title is distinct from old.title
    or new.body is distinct from old.body
    or new.channel is distinct from old.channel
    or new.related_delivery_id is distinct from old.related_delivery_id
    or new.related_offer_id is distinct from old.related_offer_id
  then
    raise exception 'Only an administrator may change notification content';
  end if;
  return new;
end;
$$;

create trigger notifications_guard_content
  before update on public.notifications
  for each row execute function public.guard_notification_content();

-- ------------------------------------------------------------- audit helper --

create or replace function public.audit_action(
  p_action text,
  p_target_type text,
  p_target_id uuid,
  p_previous_value jsonb,
  p_new_value jsonb,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  insert into public.audit_logs
    (actor_id, action, target_type, target_id, previous_value, new_value, reason)
  values
    (auth.uid(), p_action, p_target_type, p_target_id, p_previous_value, p_new_value, p_reason)
  returning id into v_id;
  return v_id;
end;
$$;

commit;
