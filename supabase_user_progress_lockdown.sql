-- SECURITY FIX — lock down user_progress writes. Run this in the Supabase SQL editor.
--
-- PROBLEM: supabase_user_progress_grants.sql granted INSERT/UPDATE on user_progress to
-- `authenticated` and added "insert own"/"update own" RLS policies. That let any logged-in
-- user write their OWN progress row directly through PostgREST (browser anon key + their
-- JWT) — setting score/levels/status='completed' WITHOUT solving anything, bypassing the
-- server's flag-validation control plane (POST /api/labs/:id/submit). Scoring-integrity break.
--
-- FIX: the client only ever READS user_progress (dashboard/leaderboard). All writes go
-- through the server with the SERVICE ROLE (which bypasses RLS). So remove every client
-- write path and keep only select-own — matching how user_wallet / user_unlocks already work.
--
-- Safe to run more than once. Does NOT touch data, and does NOT break the app: the server's
-- service-role writes are unaffected, and the client still reads its own rows.

-- 1) Remove the client-write RLS policies (reads stay via "user_progress select own").
drop policy if exists "user_progress insert own" on public.user_progress;
drop policy if exists "user_progress update own" on public.user_progress;

-- 2) Revoke client write privileges. `authenticated` (and `anon`) keep no write path;
--    SELECT for `authenticated` remains so the dashboard/leaderboard can read own rows.
revoke insert, update, delete on public.user_progress from authenticated;
revoke insert, update, delete on public.user_progress from anon;

-- 3) Belt-and-braces: ensure RLS is on and the read policy + service-role writes exist.
alter table public.user_progress enable row level security;

drop policy if exists "user_progress select own" on public.user_progress;
create policy "user_progress select own" on public.user_progress
  for select to authenticated using (user_id = auth.uid());

grant select on public.user_progress to authenticated;
-- The server control plane writes with the service role (bypasses RLS):
grant select, insert, update, delete on public.user_progress to service_role;

-- Verify (optional): should list NO insert/update policy for user_progress, and
-- authenticated should have only SELECT.
--   select polname, cmd, roles from pg_policies where tablename = 'user_progress';
--   select grantee, privilege_type from information_schema.role_table_grants
--     where table_name = 'user_progress' order by grantee, privilege_type;
