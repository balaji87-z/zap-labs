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

-- Enforce username uniqueness (partial index: ignores NULLs from legacy signups).
create unique index if not exists users_username_unique on public.users (username) where username IS NOT NULL;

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
declare
  uname text := new.raw_user_meta_data->>'username';
begin
  -- Enforce the username invariant server-side: direct/auth signups bypass the
  -- /api/users/username validator, and a hostile username lands in innerHTML
  -- sinks (stored XSS). Coerce anything invalid to a safe generated fallback.
  if uname is null or uname !~ '^[A-Za-z0-9_.-]{3,24}$' then
    uname := 'user_' || substr(new.id::text, 1, 8);
  end if;
  insert into public.users (id, username, email)
  values (new.id, uname, new.email)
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
  with check (
    -- Pre-session events (no JWT yet): narrow allowlist, nothing else.
    (user_id is null and action in ('failed_login', 'password_reset_request', 'register'))
    -- Authenticated: own rows, machine-shaped action names only.
    or (user_id = auth.uid() and action ~ '^[a-z0-9_]{1,64}$')
  );
create policy "audit_logs select own" on public.audit_logs
  for select to authenticated using (user_id = auth.uid());

-- Bound row sizes: the table is anon-writable by design, so cap what one row can
-- hold (disk-fill / noise containment). NOT VALID: enforced for new rows without
-- failing on legacy data.
alter table public.audit_logs drop constraint if exists audit_logs_action_shape;
alter table public.audit_logs add constraint audit_logs_action_shape
  check (action ~ '^[a-z0-9_]{1,64}$') not valid;
alter table public.audit_logs drop constraint if exists audit_logs_ua_cap;
alter table public.audit_logs add constraint audit_logs_ua_cap
  check (user_agent is null or char_length(user_agent) <= 512) not valid;
alter table public.audit_logs drop constraint if exists audit_logs_meta_cap;
alter table public.audit_logs add constraint audit_logs_meta_cap
  check (pg_column_size(metadata) <= 4096) not valid;

grant insert on public.audit_logs to anon, authenticated;
grant select on public.audit_logs to authenticated;

-- =============================================================================
-- 5) Service-role sequence access (identity/serial columns; no-op if none).
-- =============================================================================
grant usage, select on all sequences in schema public to service_role;

-- =============================================================================
-- 6) Back-fill (idempotent — never double-credits, thanks to ON CONFLICT).
-- =============================================================================
-- 6a) Ensure every existing auth user has a profile row (same username invariant
--     as handle_new_user: coerce anything outside ^[A-Za-z0-9_.-]{3,24}$).
insert into public.users (id, email, username)
select id, email,
  case when raw_user_meta_data->>'username' ~ '^[A-Za-z0-9_.-]{3,24}$'
    then raw_user_meta_data->>'username'
    else 'user_' || substr(id::text, 1, 8) end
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

-- ── Lab Notes ──────────────────────────────────────────────────────────────
-- Per-user, per-lab methodology/findings notes. One note per (user, lab).
create table if not exists public.lab_notes (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid references auth.users(id) on delete cascade,
  lab_id     integer not null,
  content    text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, lab_id)
);
create index if not exists lab_notes_user_idx on public.lab_notes(user_id);

alter table public.lab_notes enable row level security;
drop policy if exists "lab_notes select own" on public.lab_notes;
drop policy if exists "lab_notes insert own" on public.lab_notes;
drop policy if exists "lab_notes update own" on public.lab_notes;
create policy "lab_notes select own" on public.lab_notes
  for select to authenticated using (auth.uid() = user_id);
create policy "lab_notes insert own" on public.lab_notes
  for insert to authenticated with check (auth.uid() = user_id);
-- WITH CHECK closes the user_id-reassignment hole: without it, an update
-- could move a row into another user's (user_id, lab_id) unique slot.
create policy "lab_notes update own" on public.lab_notes
  for update to authenticated using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Writes stay server-side in practice (no client grants below); the policies
-- above are the backstop, not the boundary.
revoke insert, update, delete on public.lab_notes from authenticated, anon;
grant  select                 on public.lab_notes to authenticated;
grant  select, insert, update, delete on public.lab_notes to service_role;

-- ── Time Tracking ──────────────────────────────────────────────────────────
-- Tracks when a user first started a lab (set on first instance launch).
-- time_taken is computed server-side on completion (completed_at - first_started).
alter table public.user_progress
  add column if not exists first_started timestamptz;

-- ── Mastery Levels ──────────────────────────────────────────────────────────
-- Per-lab mastery (bronze/silver/gold) based on solve performance.
alter table public.user_progress
  add column if not exists mastery text default null;

-- ── Daily Challenge ─────────────────────────────────────────────────────────
-- One random lab per day with 2x rewards.
create table if not exists public.daily_challenges (
  challenge_date date primary key,
  lab_id integer not null,
  created_at timestamptz not null default now()
);
-- Currently unused (daily logic is pure code in server/daily.js). RLS on with
-- zero client grants so a future GRANT can't silently expose it — fail closed.
alter table public.daily_challenges enable row level security;
revoke select, insert, update, delete on public.daily_challenges from authenticated, anon;
grant  select, insert, update, delete on public.daily_challenges to service_role;

-- ── Onboarding ──────────────────────────────────────────────────────────────
-- Tracks whether a user has completed (or skipped) the first-time tutorial.
alter table public.users
  add column if not exists onboarded boolean default false;

-- ── Titles & Ranks ─────────────────────────────────────────────────────────
-- Cosmetic titles unlocked at milestones. User selects their active title.
alter table public.users
  add column if not exists title text default null;

-- ── Post-Lab Quiz Scores ───────────────────────────────────────────────────
-- One quiz attempt per user per lab. 5 questions, 5 coins per correct answer.
create table if not exists public.lab_quiz_scores (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid references auth.users(id) on delete cascade,
  lab_id       integer not null,
  score        integer not null default 0,
  total        integer not null default 5,
  completed_at timestamptz not null default now(),
  unique(user_id, lab_id)
);

alter table public.lab_quiz_scores enable row level security;
drop policy if exists "Users read own quiz scores" on public.lab_quiz_scores;
create policy "Users read own quiz scores" on public.lab_quiz_scores
  for select to authenticated using (auth.uid() = user_id);

revoke insert, update, delete on public.lab_quiz_scores from authenticated, anon;
grant  select                 on public.lab_quiz_scores to authenticated;
grant  select, insert, update, delete on public.lab_quiz_scores to service_role;

-- ── Lab Comments / Discussion ────────────────────────────────────────────────
-- Threaded comments on labs (1 level of nesting). Spoiler tags supported in content.
create table if not exists public.lab_comments (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid references auth.users(id) on delete cascade,
  lab_id      integer not null,
  parent_id   uuid references public.lab_comments(id) on delete cascade,
  content     text not null,
  created_at  timestamptz not null default now()
);
create index if not exists lab_comments_lab_idx on public.lab_comments(lab_id);
create index if not exists lab_comments_parent_idx on public.lab_comments(parent_id);

alter table public.lab_comments enable row level security;
drop policy if exists "lab_comments select own" on public.lab_comments;
drop policy if exists "lab_comments insert own" on public.lab_comments;
create policy "lab_comments select own" on public.lab_comments
  for select to authenticated using (auth.uid() = user_id);
-- NOTE: no insert/update policies by design — writes are service-role only
-- (see grants below). A policy without a grant denies; keep it that way.

revoke delete on public.lab_comments from authenticated;
-- Writes are server-only (service role validates length, same-lab parent, and
-- throttling): an authenticated client must not be able to insert unbounded
-- rows or cross-lab threads directly, bypassing those checks.
revoke insert, update on public.lab_comments from authenticated;
revoke insert, update, delete on public.lab_comments from anon;
grant  select                 on public.lab_comments to authenticated;
grant  select, insert, update, delete on public.lab_comments to service_role;

-- Upvotes on comments (toggle: insert = upvote, delete = remove)
create table if not exists public.lab_comment_upvotes (
  user_id    uuid references auth.users(id) on delete cascade,
  comment_id uuid references public.lab_comments(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, comment_id)
);

alter table public.lab_comment_upvotes enable row level security;
drop policy if exists "lab_comment_upvotes select own" on public.lab_comment_upvotes;
drop policy if exists "lab_comment_upvotes insert own" on public.lab_comment_upvotes;
drop policy if exists "lab_comment_upvotes delete own" on public.lab_comment_upvotes;
create policy "lab_comment_upvotes select own" on public.lab_comment_upvotes
  for select to authenticated using (auth.uid() = user_id);
-- NOTE: no insert/delete policies by design — votes are service-role only.
-- Direct client votes would bypass the self-vote and lab-scope checks the
-- server enforces on the toggle route.

revoke insert, delete       on public.lab_comment_upvotes from authenticated;
revoke insert, update, delete on public.lab_comment_upvotes from anon;
grant  select                 on public.lab_comment_upvotes to authenticated;
grant  select, insert, update, delete on public.lab_comment_upvotes to service_role;

-- ── Challenges (Head-to-Head Races) ─────────────────────────────────────────
create table if not exists public.challenges (
  id              uuid primary key default gen_random_uuid(),
  challenger_id   uuid references auth.users(id) on delete cascade,
  opponent_id     uuid references auth.users(id) on delete cascade,
  lab_id          integer not null,
  status          text not null default 'pending',   -- pending | active | completed | expired
  winner_id       uuid references auth.users(id) on delete set null,
  challenger_time integer,                            -- seconds, null until solved
  opponent_time   integer,                            -- seconds, null until solved
  created_at      timestamptz not null default now(),
  started_at      timestamptz,
  completed_at    timestamptz
);
create index if not exists challenges_challenger_idx on public.challenges(challenger_id);
create index if not exists challenges_opponent_idx on public.challenges(opponent_id);
create index if not exists challenges_status_idx on public.challenges(status);

alter table public.challenges enable row level security;
drop policy if exists "challenges select own" on public.challenges;
drop policy if exists "challenges insert own" on public.challenges;
create policy "challenges select own" on public.challenges
  for select to authenticated using (auth.uid() = challenger_id or auth.uid() = opponent_id);
create policy "challenges insert own" on public.challenges
  for insert to authenticated with check (
    auth.uid() = challenger_id
    -- New challenges are born pending and scoreless: the server sets status,
    -- winner, and times as the race progresses. Without these guards any
    -- authenticated client could insert a completed self-won race directly.
    and status = 'pending'
    and winner_id is null
    and challenger_time is null
    and opponent_time is null
  );

revoke update, delete on public.challenges from authenticated;
grant  select, insert              on public.challenges to authenticated;
grant  select, insert, update, delete on public.challenges to service_role;

-- ── Clans ────────────────────────────────────────────────────────────────────
create table if not exists public.clans (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  tag         text not null unique,
  description text default '',
  creator_id  uuid not null,
  created_at  timestamptz not null default now()
);

create table if not exists public.clan_members (
  clan_id   uuid not null references public.clans(id) on delete cascade,
  user_id   uuid not null,
  role      text not null default 'member' check (role in ('leader','member')),
  joined_at timestamptz not null default now(),
  primary key (clan_id, user_id)
);

create table if not exists public.clan_scores (
  clan_id   uuid primary key references public.clans(id) on delete cascade,
  score     bigint not null default 0,
  labs      integer not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.clans           enable row level security;
alter table public.clan_members   enable row level security;
alter table public.clan_scores    enable row level security;

drop policy if exists "clans read all"   on public.clans;
drop policy if exists "clans insert own" on public.clans;
-- Dead policies, dropped (not recreated): update/delete on clans have no
-- client grants (see below), so these WOULD-be policies only risk re-arming
-- on a future grant edit. No policy = deny, even if granted later.
drop policy if exists "clans update own" on public.clans;
drop policy if exists "clans delete own" on public.clans;
create policy "clans read all"    on public.clans         for select to authenticated using (true);
create policy "clans insert own"  on public.clans         for insert with check (auth.uid() = creator_id);

drop policy if exists "clan_members read all" on public.clan_members;
drop policy if exists "clan_members insert"   on public.clan_members;
-- Dead policy, dropped (not recreated): member delete has no client grant.
drop policy if exists "clan_members delete"   on public.clan_members;
create policy "clan_members read all" on public.clan_members for select to authenticated using (true);
create policy "clan_members insert"   on public.clan_members for insert with check (auth.uid() = user_id);

drop policy if exists "clan_scores read all" on public.clan_scores;
create policy "clan_scores read all"  on public.clan_scores  for select to authenticated using (true);

create table if not exists public.clan_messages (
  id         uuid primary key default gen_random_uuid(),
  clan_id    uuid not null references public.clans(id) on delete cascade,
  user_id    uuid not null,
  content    text not null,
  pinned     boolean not null default false,
  edited_at  timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.clan_message_reads (
  clan_id      uuid not null references public.clans(id) on delete cascade,
  user_id      uuid not null,
  last_read_at timestamptz not null default now(),
  primary key (clan_id, user_id)
);

create table if not exists public.clan_message_typing (
  clan_id    uuid not null references public.clans(id) on delete cascade,
  user_id    uuid not null,
  expires_at timestamptz not null default now() + interval '5 seconds',
  primary key (clan_id, user_id)
);

alter table public.clan_messages       enable row level security;
alter table public.clan_message_reads  enable row level security;
alter table public.clan_message_typing enable row level security;

drop policy if exists "clan_messages read all"    on public.clan_messages;
drop policy if exists "clan_messages read member"  on public.clan_messages;
drop policy if exists "clan_messages insert"       on public.clan_messages;
drop policy if exists "clan_messages update own"   on public.clan_messages;
drop policy if exists "clan_messages delete own"   on public.clan_messages;
-- Clan chats are membership-scoped: without this any authenticated client (anon
-- key is public) could read/post in clans they never joined. The platform reads
-- via service role (bypasses RLS); these policies bind DIRECT client access.
create policy "clan_messages read member" on public.clan_messages for select using (
  exists (select 1 from public.clan_members m
          where m.clan_id = clan_messages.clan_id and m.user_id = auth.uid())
);
create policy "clan_messages insert" on public.clan_messages for insert with check (
  auth.uid() = user_id and
  exists (select 1 from public.clan_members m
          where m.clan_id = clan_messages.clan_id and m.user_id = auth.uid())
);
create policy "clan_messages update own" on public.clan_messages for update using (
  auth.uid() = user_id and
  exists (select 1 from public.clan_members m
          where m.clan_id = clan_messages.clan_id and m.user_id = auth.uid())
);
create policy "clan_messages delete own" on public.clan_messages for delete using (
  auth.uid() = user_id and
  exists (select 1 from public.clan_members m
          where m.clan_id = clan_messages.clan_id and m.user_id = auth.uid())
);

drop policy if exists "clan_message_reads read own"   on public.clan_message_reads;
drop policy if exists "clan_message_reads upsert"     on public.clan_message_reads;
drop policy if exists "clan_message_reads update own" on public.clan_message_reads;
create policy "clan_message_reads read own"  on public.clan_message_reads  for select using (auth.uid() = user_id);
create policy "clan_message_reads upsert"    on public.clan_message_reads  for insert with check (auth.uid() = user_id);
create policy "clan_message_reads update own" on public.clan_message_reads  for update using (auth.uid() = user_id);

drop policy if exists "clan_message_typing read all"    on public.clan_message_typing;
drop policy if exists "clan_message_typing read member"  on public.clan_message_typing;
drop policy if exists "clan_message_typing upsert"       on public.clan_message_typing;
-- Dead policy, dropped (not recreated): typing delete has no client grant.
drop policy if exists "clan_message_typing delete own"   on public.clan_message_typing;
create policy "clan_message_typing read member" on public.clan_message_typing for select using (
  exists (select 1 from public.clan_members m
          where m.clan_id = clan_message_typing.clan_id and m.user_id = auth.uid())
);
create policy "clan_message_typing upsert" on public.clan_message_typing for insert with check (
  auth.uid() = user_id and
  exists (select 1 from public.clan_members m
          where m.clan_id = clan_message_typing.clan_id and m.user_id = auth.uid())
);

grant select, insert, update, delete on public.clan_messages       to service_role;
grant select, insert, update, delete on public.clan_message_reads  to service_role;
grant select, insert, update, delete on public.clan_message_typing to service_role;
grant select, insert, update, delete on public.clan_messages       to authenticated;
grant select, insert, update         on public.clan_message_reads  to authenticated;
grant select, insert                 on public.clan_message_typing to authenticated;

revoke update, delete on public.clans from authenticated;
revoke delete         on public.clan_members from authenticated;
grant  select, insert, update, delete on public.clans to service_role;
grant  select, insert, update, delete on public.clan_members to service_role;
grant  select, insert, update, delete on public.clan_scores to service_role;
grant  select, insert              on public.clans to authenticated;
grant  select, insert              on public.clan_members to authenticated;

-- ── AI Tutor usage ──────────────────────────────────────────────────────────
-- Per-(user, day) request/token counters backing the daily tutor budget.
-- SERVER-WRITE ONLY (service role). RLS on, zero client grants: no policy is
-- needed because neither anon nor authenticated has any grant on the table.
create table if not exists public.assistant_usage (
  user_id  uuid not null references auth.users(id) on delete cascade,
  day      date not null,
  requests integer not null default 0,
  tokens   integer not null default 0,
  primary key (user_id, day)
);

alter table public.assistant_usage enable row level security;
revoke select, insert, update, delete on public.assistant_usage from authenticated, anon;
grant  select, insert, update, delete on public.assistant_usage to service_role;

-- ── AI Tutor idempotency keys ─────────────────────────────────────────────
-- One row per client send (UUID from `Idempotency-Key`). Claimed atomically
-- via the PK: the insert wins, 409-conflicts read the winner. Stores the
-- completed response for replay so retries never re-spend budget or re-run
-- the model. SERVER-WRITE ONLY. Rows older than 7 days (and stale
-- in_progress rows) are swept opportunistically by the claim path.
create table if not exists public.assistant_requests (
  key        uuid primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  day        date not null,
  req_hash   text not null,
  status     text not null default 'in_progress',
  response   jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists assistant_requests_user_idx on public.assistant_requests(user_id);

alter table public.assistant_requests enable row level security;
revoke select, insert, update, delete on public.assistant_requests from authenticated, anon;
grant  select, insert, update, delete on public.assistant_requests to service_role;

-- ── Admin progress stats (RPC) ─────────────────────────────────────────────
-- Aggregates user_progress server-side so the admin overview never pulls the
-- whole table into Node. SECURITY DEFINER + service_role only.
create or replace function public.admin_progress_stats()
returns jsonb
language sql
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'totalUsers', (select count(distinct user_id) from public.user_progress where user_id is not null),
    'totalCompletions', (select count(*) from public.user_progress where status = 'completed'),
    'perLab', coalesce((select jsonb_object_agg(lab_id, labs) from (
      select lab_id, jsonb_build_object(
        'completed', count(*) filter (where status = 'completed'),
        'inProgress', count(*) filter (where status <> 'completed')) as labs
      from public.user_progress group by lab_id) t), '{}'::jsonb)
  );
$$;

revoke all on function public.admin_progress_stats() from authenticated, anon;
grant execute on function public.admin_progress_stats() to service_role;

-- ── AI Tutor analytics ─────────────────────────────────────────────────────
-- Per-(day, lab, level) successful-reply counters: which labs/levels draw the
-- most hints (lab_id 0 / level 0 = free chat). Aggregate counts only, no PII.
-- SERVER-WRITE ONLY, same posture as assistant_usage.
create table if not exists public.assistant_stats (
  day      date not null,
  lab_id   integer not null default 0,
  level    integer not null default 0,
  count    integer not null default 0,
  primary key (day, lab_id, level)
);

alter table public.assistant_stats enable row level security;
revoke select, insert, update, delete on public.assistant_stats from authenticated, anon;
grant  select, insert, update, delete on public.assistant_stats to service_role;
