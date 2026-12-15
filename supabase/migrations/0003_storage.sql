-- Stage 2 migration 0003 — private Storage buckets
-- Apply after 0002_rls.sql, in the Supabase dashboard SQL editor.
--
-- Both buckets are PRIVATE. Nothing here is publicly readable.
-- Files are fetched with signed URLs (see docs/BACKEND.md).
--
-- Path convention (enforced by the policies below):
--   <auth-user-uuid>/<anything>
-- The first folder of every object path must be the uploading user's
-- Supabase Auth id. A driver can therefore only ever reach their own
-- files; admins can read everything in the bucket.
--
-- Buckets:
-- * driver-documents   — driver verification + vehicle documents
-- * proof-of-delivery  — delivery completion photographs / evidence

begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  (
    'driver-documents',
    'driver-documents',
    false,
    10485760,
    array['application/pdf', 'image/jpeg', 'image/png']
  ),
  (
    'proof-of-delivery',
    'proof-of-delivery',
    false,
    10485760,
    array['image/jpeg', 'image/png']
  )
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------- driver-documents --

create policy "driver_documents_storage_select_own_or_admin"
  on storage.objects for select
  using (
    bucket_id = 'driver-documents'
    and (
      public.is_admin()
      or (storage.foldername(name))[1] = auth.uid()::text
    )
  );

create policy "driver_documents_storage_insert_own"
  on storage.objects for insert
  with check (
    bucket_id = 'driver-documents'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Re-upload (replace) of the driver's own document.
create policy "driver_documents_storage_update_own_or_admin"
  on storage.objects for update
  using (
    bucket_id = 'driver-documents'
    and (
      public.is_admin()
      or (storage.foldername(name))[1] = auth.uid()::text
    )
  )
  with check (
    bucket_id = 'driver-documents'
    and (
      public.is_admin()
      or (storage.foldername(name))[1] = auth.uid()::text
    )
  );

-- Only admins remove documents (for example a wrongly uploaded file).
create policy "driver_documents_storage_delete_admin"
  on storage.objects for delete
  using (
    bucket_id = 'driver-documents'
    and public.is_admin()
  );

-- ---------------------------------------------------------- proof-of-delivery --

create policy "proof_of_delivery_storage_select_own_or_admin"
  on storage.objects for select
  using (
    bucket_id = 'proof-of-delivery'
    and (
      public.is_admin()
      or (storage.foldername(name))[1] = auth.uid()::text
    )
  );

create policy "proof_of_delivery_storage_insert_own"
  on storage.objects for insert
  with check (
    bucket_id = 'proof-of-delivery'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Only admins remove delivery evidence (moderation / correction).
create policy "proof_of_delivery_storage_delete_admin"
  on storage.objects for delete
  using (
    bucket_id = 'proof-of-delivery'
    and public.is_admin()
  );

-- No UPDATE policy on proof-of-delivery objects: evidence is append-only,
-- matching the append-only proof_of_delivery table (0001_init.sql).

commit;
