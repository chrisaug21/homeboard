-- Welcome emails: whenever a row is added to public.users (a new household's
-- creator via create-household-on-signup, or a person added to an existing
-- household), ask the send-household-email edge function to email them.
--
-- The function URL and a shared secret are read from Supabase Vault, so no
-- project-specific values live in this file. Until both secrets exist the
-- trigger does nothing. To turn it on, run once in the SQL editor:
--
--   select vault.create_secret(
--     'https://<project-ref>.supabase.co/functions/v1/send-household-email',
--     'household_email_function_url');
--   select vault.create_secret('<long random string>', 'household_email_webhook_secret');
--
-- and set the same random string as the HOUSEHOLD_EMAIL_WEBHOOK_SECRET edge
-- function secret.
--
-- pg_net sends the request asynchronously after the transaction commits, so a
-- slow or failing email never blocks or rolls back the users insert.

create extension if not exists pg_net with schema extensions;

create or replace function public.notify_household_email()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, vault
as $$
declare
  v_url text;
  v_secret text;
  v_kind text;
begin
  select decrypted_secret into v_url
    from vault.decrypted_secrets where name = 'household_email_function_url' limit 1;
  select decrypted_secret into v_secret
    from vault.decrypted_secrets where name = 'household_email_webhook_secret' limit 1;

  if v_url is null or v_secret is null or new.household_id is null then
    return new;
  end if;

  -- Decide which email this is now, not when the request is processed, so a
  -- second person joining in the meantime can't flip the creator's email.
  v_kind := case
    when exists (
      select 1 from public.users
      where household_id = new.household_id and id <> new.id
    ) then 'member_added'
    else 'household_created'
  end;

  perform net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-webhook-secret', v_secret
    ),
    body := jsonb_build_object('user_id', new.id, 'kind', v_kind)
  );

  return new;
exception when others then
  -- Never let email plumbing break signup or member creation.
  raise warning 'notify_household_email failed: %', sqlerrm;
  return new;
end;
$$;

revoke all on function public.notify_household_email() from public, anon, authenticated;

drop trigger if exists users_household_email on public.users;
create trigger users_household_email
  after insert on public.users
  for each row execute function public.notify_household_email();
