-- =============================================================================
-- ZAP-LABS — canonical Supabase schema + security setup (SINGLE script).
-- Paste this ENTIRE file into the Supabase SQL editor and press Run.
--
-- Idempotent & non-destructive: safe to run repeatedly; it never drops a table
-- or deletes data. This one file supersedes the older piecemeal migrations
-- (grants / lab_levels / audit_logs / zap_coins / lockdown).
--
-- SECURITY MODEL (the invariant):
--   • Clients (browser anon key + a user's JWT) may only READ THEIR OWN rows.
--   • EVERY write goes through the ZAP-LABS server using the service role, which
--     bypasses RLS. Clients can never write user_progress / user_wallet /
--     user_unlocks / users — so they can't forge scores, mint coins, unlock
--     walkthroughs for free, or read/alter other users' data.
-- =============================================================================

create extension if not exists pgcrypto;   -- gen_random_uuid()

-- =============================================================================
-- 1) users — profile row, auto-created on signup by a trigger.
--    READ-ONLY-OWN for clients; `role` is NOT client-writable (no escalation).
-- =============================================================================
create table if not exists public.users (
  id         uuid primary key references auth.users(id) on delete cascade,
  username   text,
  email      text,
  role       text not null default 'student',
  created_at timestamptz not null default now()
);
-- Bring an older users table up to shape (no-ops if columns already exist).
alter table public.users add column if not exists username   text;
alter table public.users add column if not exists email      text;
alter table public.users add column if not exists role       text not null default 'student';
alter table public.users add column if not exists created_at timestamptz not null default now();

alter table public.users enable row level security;

-- Remove every legacy/insecure policy — including the dangerous "FOR ALL to any
-- authenticated user" one that let ANY logged-in user read and edit ALL profiles
-- (and set their own role). Order: drop, then create the safe one.
drop policy if exists "Allow authenticated"              on public.users;
drop policy if exists "Enable all for authenticated users" on public.users;
drop policy if exists "Users can update own profile"     on public.users;
drop policy if exists "Users can view own profile"       on public.users;
drop policy if exists "users select own"                 on public.users;

create policy "users select own" on public.users
  for select to authenticated using (auth.uid() = id);

revoke insert, update, delete on public.users from authenticated;
revoke insert, update, delete on public.users from anon;
grant  select                 on public.users to authenticated;
grant  select, insert, update, delete on public.users to service_role;

-- Auto-create the profile on signup. SECURITY DEFINER → runs as the table owner,
-- so it bypasses RLS to insert. Pinned search_path (hardening best practice).
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.users (id, username, email)
  values (new.id, new.raw_user_meta_data->>'username', new.email)
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- =============================================================================
-- 2) user_progress — per (user, lab) scoring. SERVER-WRITE ONLY.
-- =============================================================================
create table if not exists public.user_progress (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid references auth.users(id) on delete cascade,
  lab_id       integer,
  status       text default 'not_started',
  score        integer default 0,
  levels       jsonb not null default '[]'::jsonb,   -- which levels are solved
  hints_used   integer default 0,
  time_taken   integer,
  completed_at timestamptz,
  created_at   timestamptz default now()
);
alter table public.user_progress add column if not exists levels jsonb not null default '[]'::jsonb;

alter table public.user_progress enable row level security;

-- Drop every legacy policy, INCLUDING the insecure client-write ones that let a
-- user forge their own score/levels/status via PostgREST (bypassing flag checks).
drop policy if exists "Users can view own progress"        on public.user_progress;
drop policy if exists "Users can insert own progress"      on public.user_progress;
drop policy if exists "Users can update own progress"      on public.user_progress;
drop policy if exists "Enable all for authenticated users" on public.user_progress;
drop policy if exists "user_progress select own"           on public.user_progress;
drop policy if exists "user_progress insert own"           on public.user_progress;
drop policy if exists "user_progress update own"           on public.user_progress;

create policy "user_progress select own" on public.user_progress
  for select to authenticated using (auth.uid() = user_id);

revoke insert, update, delete on public.user_progress from authenticated;
revoke insert, update, delete on public.user_progress from anon;
grant  select                 on public.user_progress to authenticated;
grant  select, insert, update, delete on public.user_progress to service_role;

-- =============================================================================
-- 3) user_wallet + user_unlocks — ZAP coins. SERVER-WRITE ONLY.
-- =============================================================================
create table if not exists public.user_wallet (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  coins      integer not null default 200,
  updated_at timestamptz not null default now()
);
create table if not exists public.user_unlocks (
  user_id     uuid not null references auth.users(id) on delete cascade,
  lab_id      integer not null,
  unlocked_at timestamptz not null default now(),
  primary key (user_id, lab_id)
);

alter table public.user_wallet  enable row level security;
alter table public.user_unlocks enable row level security;

drop policy if exists "user_wallet select own"  on public.user_wallet;
create policy "user_wallet select own" on public.user_wallet
  for select to authenticated using (auth.uid() = user_id);

drop policy if exists "user_unlocks select own" on public.user_unlocks;
create policy "user_unlocks select own" on public.user_unlocks
  for select to authenticated using (auth.uid() = user_id);

revoke insert, update, delete on public.user_wallet  from authenticated;
revoke insert, update, delete on public.user_wallet  from anon;
revoke insert, update, delete on public.user_unlocks from authenticated;
revoke insert, update, delete on public.user_unlocks from anon;
grant  select on public.user_wallet  to authenticated;
grant  select on public.user_unlocks to authenticated;
grant  select, insert, update, delete on public.user_wallet  to service_role;
grant  select, insert, update, delete on public.user_unlocks to service_role;

-- =============================================================================
-- 4) audit_logs — append-only trail. Clients may INSERT their own/anon events
--    (used for failed_login before a session exists) and READ only their own.
-- =============================================================================
create table if not exists public.audit_logs (
  id         bigint generated always as identity primary key,
  user_id    uuid references auth.users(id) on delete set null,
  action     text not null,
  user_agent text,
  metadata   jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists audit_logs_user_id_idx    on public.audit_logs(user_id);
create index if not exists audit_logs_created_at_idx on public.audit_logs(created_at desc);

alter table public.audit_logs enable row level security;

drop policy if exists "audit_logs insert"     on public.audit_logs;
drop policy if exists "audit_logs select own" on public.audit_logs;

create policy "audit_logs insert" on public.audit_logs
  for insert to anon, authenticated
  with check (user_id is null or user_id = auth.uid());
create policy "audit_logs select own" on public.audit_logs
  for select to authenticated using (user_id = auth.uid());

grant insert on public.audit_logs to anon, authenticated;
grant select on public.audit_logs to authenticated;

-- =============================================================================
-- 5) Service-role sequence access (identity/serial columns; no-op if none).
-- =============================================================================
grant usage, select on all sequences in schema public to service_role;

-- =============================================================================
-- 6) Back-fill (idempotent — never double-credits, thanks to ON CONFLICT).
-- =============================================================================
-- 6a) Ensure every existing auth user has a profile row.
insert into public.users (id, email, username)
select id, email, raw_user_meta_data->>'username'
from auth.users
on conflict (id) do nothing;

-- 6b) Give every existing user their 200 starting coins + a retroactive reward
--     for levels already completed (low 10 / medium 20 / high 30).
insert into public.user_wallet (user_id, coins)
select u.id, 200 + coalesce(bf.bonus, 0)
from auth.users u
left join (
  select user_id,
    sum(
      (case when levels ? 'low'    then 10 else 0 end) +
      (case when levels ? 'medium' then 20 else 0 end) +
      (case when levels ? 'high'   then 30 else 0 end)
    ) as bonus
  from public.user_progress
  group by user_id
) bf on bf.user_id = u.id
on conflict (user_id) do nothing;

-- =============================================================================
-- 7) Achievements, first-blood & seasons — SERVER-WRITE ONLY. Read via server
--    endpoints (service role): /api/achievements, /api/leaderboard/season,
--    /api/first-bloods. The leaderboard join to usernames must happen server-side
--    because public.users is select-own for clients.
-- =============================================================================

-- 7a) first_bloods — the FIRST solver of each (lab, level). The composite PK makes
--     the claim race-safe: exactly one insert wins, everyone else gets a 409.
create table if not exists public.first_bloods (
  lab_id     integer not null,
  level      text    not null,
  user_id    uuid    not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (lab_id, level)
);
create index if not exists first_bloods_user_idx    on public.first_bloods(user_id);
create index if not exists first_bloods_created_idx on public.first_bloods(created_at desc);

-- 7b) user_achievements — one row per earned achievement (idempotent unlock).
create table if not exists public.user_achievements (
  user_id     uuid not null references auth.users(id) on delete cascade,
  achievement text not null,
  earned_at   timestamptz not null default now(),
  primary key (user_id, achievement)
);

-- 7c) season_scores — per-(season, user) points earned within an ISO-week season
--     (the weekly leaderboard; lifetime score in user_progress is untouched).
create table if not exists public.season_scores (
  season_id  text not null,
  user_id    uuid not null references auth.users(id) on delete cascade,
  points     integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (season_id, user_id)
);
create index if not exists season_scores_board_idx on public.season_scores(season_id, points desc);

alter table public.first_bloods       enable row level security;
alter table public.user_achievements  enable row level security;
alter table public.season_scores      enable row level security;

-- Clients may read their OWN achievements (own badge wall); first_bloods/season_scores
-- are surfaced only through the sanitized server endpoints, so no client select policy.
drop policy if exists "user_achievements select own" on public.user_achievements;
create policy "user_achievements select own" on public.user_achievements
  for select to authenticated using (auth.uid() = user_id);

revoke insert, update, delete on public.first_bloods      from authenticated, anon;
revoke insert, update, delete on public.user_achievements from authenticated, anon;
revoke insert, update, delete on public.season_scores     from authenticated, anon;
revoke select on public.first_bloods  from authenticated, anon;
revoke select on public.season_scores from authenticated, anon;
grant  select on public.user_achievements to authenticated;
grant  select, insert, update, delete on public.first_bloods      to service_role;
grant  select, insert, update, delete on public.user_achievements to service_role;
grant  select, insert, update, delete on public.season_scores     to service_role;

-- 7d) season_results — the settled outcome of each ended season (one row per season, the
--     PK makes settlement idempotent so the champion is paid exactly once). SERVER-WRITE
--     ONLY; surfaced via /api/leaderboard/season/results (sanitized).
create table if not exists public.season_results (
  season_id     text primary key,
  winner_id     uuid references auth.users(id) on delete set null,
  winner_points integer not null default 0,
  reward_coins  integer not null default 0,
  settled_at    timestamptz not null default now()
);
create index if not exists season_results_settled_idx on public.season_results(settled_at desc);

alter table public.season_results enable row level security;
revoke select, insert, update, delete on public.season_results from authenticated, anon;
grant  select, insert, update, delete on public.season_results to service_role;
