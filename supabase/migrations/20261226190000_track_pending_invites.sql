-- Track invited people who haven't chosen a password yet.
--
-- Invite status used to be read from auth.users.encrypted_password being
-- empty. It never is: Supabase Auth stores a random password when an admin
-- creates a user without one. Invitees therefore looked like they already had
-- a password, so their email had no set-password link and Settings offered no
-- Resend.
--
-- users.invite_pending now records it explicitly:
--   * set by invite-household-member when it links a new login
--   * cleared by a trigger when that person's password changes, whichever page
--     they used (/join or /reset)
-- Browsers can't write it: authenticated may update only display_name and
-- preferences.
--
-- Apply this BEFORE deploying the matching invite-household-member, which
-- writes the new column. send-household-email needs no redeploy: it calls
-- auth_user_has_password, redefined below.

alter table public.users
  add column if not exists invite_pending boolean not null default false;

-- Runs inside the Auth service's password update, so it must never block it.
create or replace function public.clear_invite_pending()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.users
    set invite_pending = false
    where id = new.id and invite_pending;
  return new;
exception when others then
  raise warning 'clear_invite_pending failed: %', sqlerrm;
  return new;
end;
$$;

revoke all on function public.clear_invite_pending() from public, anon, authenticated;

drop trigger if exists auth_users_clear_invite_pending on auth.users;
create trigger auth_users_clear_invite_pending
  after update of encrypted_password on auth.users
  for each row
  when (old.encrypted_password is distinct from new.encrypted_password)
  execute function public.clear_invite_pending();

-- People invited before this fix who have never signed in: they were never
-- given a way to choose a password. This makes Resend available for them.
update public.users as u
  set invite_pending = true
  from auth.users as au
  where au.id = u.id
    and au.last_sign_in_at is null;

-- True once the person has chosen their own password.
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
  ) and not exists (
    select 1 from public.users where id = p_user_id and invite_pending
  );
$$;

revoke all on function public.auth_user_has_password(uuid) from public, anon, authenticated;
grant execute on function public.auth_user_has_password(uuid) to service_role;

create or replace function public.get_household_members_with_login_status(target_household_id uuid)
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
      select 1 from public.users as u
      where u.member_id = hm.id and u.invite_pending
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
