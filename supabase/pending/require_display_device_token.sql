-- Stage 2 of 2. DO NOT APPLY until every wall display runs v2.5.60 or later:
-- older versions don't send their device token and would lose all their data.
-- To check, look for x-client-info "homeboard-display/<version>" in the API logs.
--
-- Removes the last open anon policies, leaving only the token-checked
-- display_* policies added in stage 1 (lock_down_household_access). Move this
-- file into supabase/migrations once applied.
drop policy if exists "anon_select_households" on public.households;
drop policy if exists "household_members: anon read" on public.household_members;
drop policy if exists "anon_select_countdowns" on public.countdowns;
drop policy if exists "anon_select_meal_plan" on public.meal_plan;
drop policy if exists "anon_select_meal_plan_notes" on public.meal_plan_notes;
drop policy if exists "anon_select_todos" on public.todos;
drop policy if exists "todos: anon insert" on public.todos;
drop policy if exists "todos: anon update" on public.todos;
drop policy if exists "anon_select_scorecards" on public.scorecards;
drop policy if exists "scorecards: anon update" on public.scorecards;
drop policy if exists "anon_select_scorecard_sessions" on public.scorecard_sessions;
drop policy if exists "scorecard_sessions: anon insert" on public.scorecard_sessions;
drop policy if exists "scorecard_sessions: anon update" on public.scorecard_sessions;
