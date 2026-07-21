-- ZAP coins economy. Run this in the Supabase SQL editor.
--
-- Adds two tables:
--   user_wallet   — one coin balance per user (starts at 200).
--   user_unlocks  — which lab walkthroughs a user has bought (50 coins each).
--
-- All coin MUTATIONS go through the server with the service role (like
-- user_progress) so a client can never mint/spend coins. Authenticated users may
-- only READ their own wallet/unlocks (for the HUD), never write them directly.

-- ── wallet: one row per user, coins is a running balance ──
create table if not exists public.user_wallet (
  user_id uuid primary key references auth.users (id) on delete cascade,
  coins integer not null default 200,
  updated_at timestamptz not null default now()
);

-- ── unlocks: (user, lab) → walkthrough purchased ──
create table if not exists public.user_unlocks (
  user_id uuid not null references auth.users (id) on delete cascade,
  lab_id integer not null,
  unlocked_at timestamptz not null default now(),
  primary key (user_id, lab_id)
);

-- ── RLS: a user can read only their own wallet/unlocks; no client writes ──
alter table public.user_wallet enable row level security;
drop policy if exists "user_wallet select own" on public.user_wallet;
create policy "user_wallet select own" on public.user_wallet
  for select to authenticated using (user_id = auth.uid());

alter table public.user_unlocks enable row level security;
drop policy if exists "user_unlocks select own" on public.user_unlocks;
create policy "user_unlocks select own" on public.user_unlocks
  for select to authenticated using (user_id = auth.uid());

-- Reads for the client (own rows only, enforced by RLS above):
grant select on public.user_wallet to authenticated;
grant select on public.user_unlocks to authenticated;

-- The server control plane (award on solve / spend on unlock) uses the service role:
grant select, insert, update, delete on public.user_wallet to service_role;
grant select, insert, update, delete on public.user_unlocks to service_role;
grant usage, select on all sequences in schema public to service_role;

-- ── Back-fill: give EVERY existing user their 200 starting balance, plus a
--    retroactive reward for every level they have already completed
--    (low 10 / medium 20 / high 30). Runs once; re-running is a no-op because of
--    ON CONFLICT DO NOTHING (it never double-credits an existing wallet).
insert into public.user_wallet (user_id, coins)
select
  u.id,
  200 + coalesce(bf.bonus, 0)
from auth.users u
left join (
  select
    user_id,
    sum(
      (case when levels ? 'low'    then 10 else 0 end) +
      (case when levels ? 'medium' then 20 else 0 end) +
      (case when levels ? 'high'   then 30 else 0 end)
    ) as bonus
  from public.user_progress
  group by user_id
) bf on bf.user_id = u.id
on conflict (user_id) do nothing;
