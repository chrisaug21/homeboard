-- Stage 1 of 2. Safe with display code that predates device-token requests.
--
--  * Removes anonymous writes the wall display never makes.
--  * Stops signed-in users reading or writing other households' rows.
--  * Adds display_household_id() and per-household display policies. They only
--    start to matter once stage 2 removes the open anon policies.

-- ---------------------------------------------------------------------- users
-- Users could edit their own row's household_id and role, i.e. move themselves
-- into any household and defeat every auth_household_id() policy. The app only
-- ever updates these two columns; everything else is done by edge functions.
revoke all on public.users from anon;
revoke insert, update, delete, truncate on public.users from authenticated;
grant update (display_name, preferences) on public.users to authenticated;

-- ------------------------------------------------- countdowns and meal tables
-- Read-only on the display. The "anon read" policies targeted every role, so
-- signed-in users could read all households; anon_select_* stays for now.
drop policy if exists "countdowns: anon insert" on public.countdowns;
drop policy if exists "countdowns: anon update" on public.countdowns;
drop policy if exists "countdowns: anon delete" on public.countdowns;
drop policy if exists "countdowns: anon read" on public.countdowns;

drop policy if exists "meal_plan: anon insert" on public.meal_plan;
drop policy if exists "meal_plan: anon update" on public.meal_plan;
drop policy if exists "meal_plan: anon read" on public.meal_plan;

drop policy if exists "anon can insert meal_plan_notes" on public.meal_plan_notes;
drop policy if exists "anon can update meal_plan_notes" on public.meal_plan_notes;
drop policy if exists "anon can delete meal_plan_notes" on public.meal_plan_notes;
drop policy if exists "anon can select meal_plan_notes" on public.meal_plan_notes;

-- The display never touches the meal library at all.
drop policy if exists "anon_insert_meal_library" on public.meal_library;
drop policy if exists "anon_delete_meal_library" on public.meal_library;
drop policy if exists "anon_select_meal_library" on public.meal_library;

revoke insert, update, delete, truncate on
  public.countdowns, public.meal_plan, public.meal_plan_notes,
  public.households, public.household_members
  from anon;
revoke all on public.meal_library from anon;

-- ------------------------------------------------------- todos and scorecards
-- The display checks off to-dos (update, plus insert for the next recurrence),
-- runs games (session insert/update) and archives scorecards (update).
drop policy if exists "todos: anon read" on public.todos;
drop policy if exists "todos: anon delete generated instances" on public.todos;
alter policy "todos: anon insert" on public.todos to anon;
alter policy "todos: anon update" on public.todos to anon;

drop policy if exists "scorecards: anon insert" on public.scorecards;
drop policy if exists "scorecards: anon delete" on public.scorecards;
drop policy if exists "scorecards: anon select" on public.scorecards;
drop policy if exists "scorecard_sessions: anon delete" on public.scorecard_sessions;
drop policy if exists "scorecard_sessions: anon select" on public.scorecard_sessions;

revoke delete, truncate on public.todos, public.scorecard_sessions from anon;
revoke insert, delete, truncate on public.scorecards from anon;

-- ------------------------------------------------------------- wedding tables
-- The display's RSVP screen retired after 2026-10-10, so only the wedding
-- household's admins need these. "rsvps: anon insert" stays: the wedding site
-- owns that table and inserts into it.
drop policy if exists "rsvps: read by household" on public.rsvps;
drop policy if exists "rsvps: update by household" on public.rsvps;
drop policy if exists "rsvps: delete by household" on public.rsvps;
drop policy if exists "rsvps: authenticated insert" on public.rsvps;
create policy "rsvps: authenticated own household" on public.rsvps
  for all to authenticated
  using (household_id = (select public.auth_household_id()))
  with check (household_id = (select public.auth_household_id()));
revoke select, update, delete, truncate on public.rsvps from anon;

-- invited_parties has no household_id; it belongs to the wedding household.
drop policy if exists "invited_parties: read" on public.invited_parties;
drop policy if exists "invited_parties: anon insert" on public.invited_parties;
drop policy if exists "invited_parties: anon update" on public.invited_parties;
drop policy if exists "invited_parties: anon delete" on public.invited_parties;
drop policy if exists "invited_parties: authenticated insert" on public.invited_parties;
drop policy if exists "invited_parties: authenticated update" on public.invited_parties;
drop policy if exists "invited_parties: authenticated delete" on public.invited_parties;
create policy "invited_parties: wedding household" on public.invited_parties
  for all to authenticated
  using ((select public.auth_household_id()) = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890'::uuid)
  with check ((select public.auth_household_id()) = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890'::uuid);
revoke all on public.invited_parties from anon;

-- ----------------------------------------------------------- display identity
-- Household of the paired display making this request, from the secret token it
-- sends in the x-device-token header. Null without a valid, unrevoked token.
create or replace function public.display_household_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select d.household_id
  from public.display_devices d
  where d.revoked_at is null
    and d.token_hash = encode(sha256(convert_to(
      nullif(current_setting('request.headers', true), '')::json ->> 'x-device-token',
      'UTF8')), 'hex')
$$;
revoke all on function public.display_household_id() from public, authenticated;
grant execute on function public.display_household_id() to anon;

create policy "display_select_households" on public.households
  for select to anon using (id = (select public.display_household_id()));
create policy "display_select_household_members" on public.household_members
  for select to anon using (household_id = (select public.display_household_id()));
create policy "display_select_countdowns" on public.countdowns
  for select to anon using (household_id = (select public.display_household_id()));
create policy "display_select_meal_plan" on public.meal_plan
  for select to anon using (household_id = (select public.display_household_id()));
create policy "display_select_meal_plan_notes" on public.meal_plan_notes
  for select to anon using (household_id = (select public.display_household_id()));

create policy "display_select_todos" on public.todos
  for select to anon using (household_id = (select public.display_household_id()));
create policy "display_insert_todos" on public.todos
  for insert to anon with check (household_id = (select public.display_household_id()));
create policy "display_update_todos" on public.todos
  for update to anon
  using (household_id = (select public.display_household_id()))
  with check (household_id = (select public.display_household_id()));

create policy "display_select_scorecards" on public.scorecards
  for select to anon using (household_id = (select public.display_household_id()));
create policy "display_update_scorecards" on public.scorecards
  for update to anon
  using (household_id = (select public.display_household_id()))
  with check (household_id = (select public.display_household_id()));

create policy "display_select_scorecard_sessions" on public.scorecard_sessions
  for select to anon using (household_id = (select public.display_household_id()));
create policy "display_insert_scorecard_sessions" on public.scorecard_sessions
  for insert to anon with check (household_id = (select public.display_household_id()));
create policy "display_update_scorecard_sessions" on public.scorecard_sessions
  for update to anon
  using (household_id = (select public.display_household_id()))
  with check (household_id = (select public.display_household_id()));
