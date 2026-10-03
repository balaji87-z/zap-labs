-- =============================================================================
-- ZAP-LABS — ZapLabs Studio contact inbox (P2). SINGLE script.
-- Paste this ENTIRE file into the Supabase SQL editor and press Run.
--
-- Idempotent & non-destructive: safe to run repeatedly; never drops a table
-- or deletes data. Same security model as hardware-schema.sql:
--   • EVERY write goes through the ZAP-LABS server using the service role.
--   • Clients (anon key + user JWT) have NO access — RLS on, zero policies.
-- The server inserts via PostgREST (server/studio-contact.js) and also emails
-- the message through Resend when configured (both paths, user decision).
-- =============================================================================

create extension if not exists pgcrypto;   -- gen_random_uuid()

create table if not exists public.studio_contact_messages (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  name        text not null check (char_length(name) between 1 and 120),
  email       text not null check (char_length(email) <= 254),
  topic       text not null default 'general'
              check (topic in ('general','feedback','bug','press','partnership','education','other')),
  message     text not null check (char_length(message) between 1 and 4000),
  user_id     uuid,              -- nullable: the form works signed-out later
  ip_hash     text not null default '',   -- sha256(ip)[:32] — never a raw IP
  user_agent  text not null default ''
);

-- Service-role writes only: RLS with zero policies denies anon/authenticated,
-- and the explicit revoke closes the default Supabase grants too.
alter table public.studio_contact_messages enable row level security;
revoke all on public.studio_contact_messages from anon, authenticated;

create index if not exists studio_contact_messages_created_idx
  on public.studio_contact_messages (created_at desc);
