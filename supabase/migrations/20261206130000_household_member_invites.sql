-- Household member invites (invite-household-member edge function + /join page).
--
-- 1. find_auth_user_id_by_email: lets the edge function (service role only)
--    see whether an email already has a login before creating one.
-- 2. get_household_members_with_login_status gains invite_pending: the member
--    has a linked login that has never signed in (invited, not yet joined).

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
        and au.last_sign_in_at is null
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
