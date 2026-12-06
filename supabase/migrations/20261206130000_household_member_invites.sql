-- Household member invites (invite-household-member edge function + /join page).
--
-- 1. find_auth_user_id_by_email: lets the edge function (service role only)
--    see whether an email already has a login before creating one.
-- 2. get_household_members_with_login_status gains invite_pending: the member
--    has a linked login that has no password yet (invited, not yet joined).
--    Based on the password, not last_sign_in_at: opening the emailed link
--    signs the person in before they choose a password.
-- 3. auth_user_has_password / household_email_configured: service-role-only
--    checks used by the invite and email edge functions.

create or replace function public.find_auth_user_id_by_email(p_email text)
returns uuid
language sql
security definer
set search_path = public, auth
stable
as $$
  select id from auth.users where lower(email) = lower(btrim(p_email)) limit 1;
$$;

revoke all on function public.find_auth_user_id_by_email(text) from public, anon, authenticated;
grant execute on function public.find_auth_user_id_by_email(text) to service_role;

drop function if exists public.get_household_members_with_login_status(uuid);

create function public.get_household_members_with_login_status(target_household_id uuid)
returns table(
  id uuid,
  display_name text,
  color text,
  is_active boolean,
  created_at timestamptz,
  has_linked_login boolean,
  invite_pending boolean
)
language sql
security definer
set search_path = public, auth
as $$
  select
    hm.id,
    hm.display_name,
    hm.color,
    hm.is_active,
    hm.created_at,
    exists (
      select 1 from public.users as u where u.member_id = hm.id
    ) as has_linked_login,
    exists (
      select 1
      from public.users as u
      join auth.users as au on au.id = u.id
      where u.member_id = hm.id
        and coalesce(au.encrypted_password, '') = ''
    ) as invite_pending
  from public.household_members as hm
  where hm.household_id = target_household_id
    and hm.is_active = true
    and exists (
      select 1
      from public.users as viewer
      where viewer.id = auth.uid()
        and viewer.household_id = target_household_id
    )
  order by lower(hm.display_name);
$$;

revoke all on function public.get_household_members_with_login_status(uuid) from public, anon;
grant execute on function public.get_household_members_with_login_status(uuid) to authenticated;

create or replace function public.auth_user_has_password(p_user_id uuid)
returns boolean
language sql
security definer
set search_path = public, auth
stable
as $$
  select coalesce(
    (select coalesce(encrypted_password, '') <> '' from auth.users where id = p_user_id),
    false
  );
$$;

revoke all on function public.auth_user_has_password(uuid) from public, anon, authenticated;
grant execute on function public.auth_user_has_password(uuid) to service_role;

-- True when both Vault secrets the users_household_email trigger needs exist,
-- so an invite can refuse up front instead of reporting an email that never sends.
create or replace function public.household_email_configured()
returns boolean
language sql
security definer
set search_path = public, vault
stable
as $$
  select
    exists (select 1 from vault.decrypted_secrets where name = 'household_email_function_url')
    and exists (select 1 from vault.decrypted_secrets where name = 'household_email_webhook_secret');
$$;

revoke all on function public.household_email_configured() from public, anon, authenticated;
grant execute on function public.household_email_configured() to service_role;
