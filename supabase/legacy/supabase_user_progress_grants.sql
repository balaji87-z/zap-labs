-- Run this in the Supabase SQL editor if the dashboard/leaderboard in app.html
-- can't read a logged-in user's own lab progress (permission denied for table user_progress).
-- Assumes user_progress already has a user_id column (uuid, references auth.users).
-- Does NOT touch the table's existing structure or data.

alter table public.user_progress enable row level security;

-- Clients only READ their own progress (dashboard/leaderboard). They must NOT be able to
-- write it directly, or a user could forge score/levels/status via PostgREST and bypass
-- the server's flag-validation control plane (all writes go through the SERVICE ROLE).
-- See supabase_user_progress_lockdown.sql for the rationale.
drop policy if exists "user_progress select own" on public.user_progress;
create policy "user_progress select own" on public.user_progress
  for select
  to authenticated
  using (user_id = auth.uid());

-- Remove any legacy client-write policies/grants (older versions of this file added them).
drop policy if exists "user_progress insert own" on public.user_progress;
drop policy if exists "user_progress update own" on public.user_progress;
revoke insert, update, delete on public.user_progress from authenticated;
revoke insert, update, delete on public.user_progress from anon;

grant select on public.user_progress to authenticated;

-- The server's control plane (POST /api/labs/:id/submit) writes completions with
-- the SERVICE ROLE. Without these grants the write is denied (HTTP 403) and no
-- progress/points/streak ever persists, even though the flag was correct.
-- DELETE lets the server reset/remove a user's progress rows (e.g. admin resets).
grant select, insert, update, delete on public.user_progress to service_role;

-- If user_progress.id is a serial/identity column, the service role also needs
-- its sequence (harmless if the id is a uuid default — the grant just no-ops on
-- any sequences that exist):
grant usage, select on all sequences in schema public to service_role;
