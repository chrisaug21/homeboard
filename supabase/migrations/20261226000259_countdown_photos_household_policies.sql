-- Countdown photo storage rules were hardcoded to a single household id (and
-- open to the anon role), so every other household's uploads were rejected.
-- Signed-in users may now manage only their own household's folder. The bucket
-- is public, so the display's photo URLs do not depend on these policies.
drop policy if exists "countdown photos insert" on storage.objects;
drop policy if exists "countdown photos select" on storage.objects;
drop policy if exists "countdown photos update" on storage.objects;
drop policy if exists "countdown photos delete" on storage.objects;
drop policy if exists "countdown photos household access" on storage.objects;

create policy "countdown photos household access" on storage.objects
for all to authenticated
using (
  bucket_id = 'countdown-photos'
  and (storage.foldername(name))[1] = (select public.auth_household_id())::text
)
with check (
  bucket_id = 'countdown-photos'
  and (storage.foldername(name))[1] = (select public.auth_household_id())::text
);
