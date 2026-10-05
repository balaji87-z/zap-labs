-- =============================================================================
-- ZAP-LABS STUDIO — schema for the DEDICATED Supabase project (P5a). SINGLE script.
-- Paste this ENTIRE file into the NEW project's SQL editor and press Run.
--
-- Idempotent & non-destructive: safe to run repeatedly; never drops a table
-- or deletes data. Same security model as the original project's tables:
--   • EVERY read/write goes through the ZAP-LABS server using the service role.
--   • Clients (anon key + user JWT) have NO access — RLS on, zero policies,
--     and the explicit revoke closes the default Supabase grants too.
-- After this, run `node server/studio-migrate.js` to copy the catalog, boards
-- and the demo account across from the original project.
-- =============================================================================

create extension if not exists pgcrypto;   -- gen_random_uuid()

-- ── Boards (the studio's projects live here; legacy lab keeps its own copy
--    in the original project until P8 retirement) ─────────────────────────────
create table if not exists public.hardware_projects (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null,
  name            text not null,
  description     text not null default '',
  mode            text not null default 'manual',
  target_platform text not null default 'generic',
  power_source    text not null default 'usb',
  design          jsonb not null default '{}'::jsonb,
  revision        integer not null default 1,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  visibility      text not null default 'private'
                  check (visibility in ('private','public'))   -- P5b gallery
);

-- ── Component catalog (the Library panel's live source; 15 seeded parts) ────
create table if not exists public.hardware_component_catalog (
  id                  uuid primary key default gen_random_uuid(),
  name                text not null,
  category            text not null,
  part_number         text,
  manufacturer        text,
  pins                jsonb not null default '[]'::jsonb,
  symbol              text,
  footprint           text,
  properties          jsonb not null default '{}'::jsonb,
  datasheet_url       text,
  source              text,
  license             text,
  verification_status text not null default 'unverified',
  version             text not null default '1.0.0',
  created_at          timestamptz not null default now()
);

-- ── Validation runs (DRC/ERC history per board) ──────────────────────────────
create table if not exists public.hardware_validations (
  id            uuid primary key default gen_random_uuid(),
  project_id    uuid not null,
  severity      text not null,
  category      text not null,
  message       text not null,
  component_ids jsonb not null default '[]'::jsonb,
  pin_ids       jsonb not null default '[]'::jsonb,
  net_ids       jsonb not null default '[]'::jsonb,
  revision      integer,
  created_at    timestamptz not null default now()
);

-- ── AI change sets (P4d proposal history) ────────────────────────────────────
create table if not exists public.hardware_ai_changes (
  id         uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  change_set jsonb not null,
  status     text not null,
  created_at timestamptz not null default now()
);

-- ── Version history (P6) ─────────────────────────────────────────────────────
create table if not exists public.hardware_revisions (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null,
  revision_number integer not null,
  user_id         uuid,
  change_summary  text not null,
  design_snapshot jsonb not null,
  created_at      timestamptz not null default now()
);

-- ── Normalized nets/pins (legacy lab shape; studio stores these in design
--    JSONB — tables exist so the shared router's routes never 500) ────────────
create table if not exists public.hardware_nets (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null,
  name        text not null,
  connections jsonb not null default '[]'::jsonb,
  created_at  timestamptz not null default now()
);

create table if not exists public.hardware_pins (
  id            uuid primary key default gen_random_uuid(),
  component_id  uuid not null,
  name          text not null,
  number        integer,
  type          text,
  voltage_range text,
  signal_type   text,
  created_at    timestamptz not null default now()
);

-- ── Contact inbox (same shape as server/studio-contact-schema.sql) ───────────
create table if not exists public.studio_contact_messages (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  name        text not null check (char_length(name) between 1 and 120),
  email       text not null check (char_length(email) <= 254),
  topic       text not null default 'general'
              check (topic in ('general','feedback','bug','press','partnership','education','other')),
  message     text not null check (char_length(message) between 1 and 4000),
  user_id     uuid,
  ip_hash     text not null default '',
  user_agent  text not null default ''
);

-- ── Lock everything down: service-role access only ───────────────────────────
do $$
declare t text;
begin
  foreach t in array array[
    'hardware_projects','hardware_component_catalog','hardware_validations',
    'hardware_ai_changes','hardware_revisions','hardware_nets','hardware_pins',
    'studio_contact_messages'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- ── Indexes (dashboard sort + per-board reads) ───────────────────────────────
create index if not exists hardware_projects_user_idx
  on public.hardware_projects (user_id, updated_at desc);
create index if not exists hardware_projects_updated_idx
  on public.hardware_projects (updated_at desc);
create index if not exists hardware_validations_project_idx
  on public.hardware_validations (project_id, created_at desc);
create index if not exists hardware_revisions_project_idx
  on public.hardware_revisions (project_id, revision_number desc);
create index if not exists hardware_ai_changes_project_idx
  on public.hardware_ai_changes (project_id, created_at desc);
create index if not exists hardware_nets_project_idx
  on public.hardware_nets (project_id);
create index if not exists hardware_pins_component_idx
  on public.hardware_pins (component_id);
create index if not exists studio_contact_messages_created_idx
  on public.studio_contact_messages (created_at desc);
