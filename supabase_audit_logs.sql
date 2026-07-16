-- Run this once in the Supabase SQL editor (Project > SQL Editor > New query).
-- Creates the audit_logs table used by js/audit.js.

create table if not exists public.audit_logs (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users(id) on delete set null,
  action text not null,
  user_agent text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists audit_logs_user_id_idx on public.audit_logs(user_id);
create index if not exists audit_logs_created_at_idx on public.audit_logs(created_at desc);

alter table public.audit_logs enable row level security;

-- Any signed-in user (and anon, for pre-login events like failed_login) can insert their own events.
create policy "audit_logs insert" on public.audit_logs
  for insert
  to anon, authenticated
  with check (user_id is null or user_id = auth.uid());

-- Users can only read their own audit trail.
create policy "audit_logs select own" on public.audit_logs
  for select
  to authenticated
  using (user_id = auth.uid());

grant insert on public.audit_logs to anon, authenticated;
grant select on public.audit_logs to authenticated;
