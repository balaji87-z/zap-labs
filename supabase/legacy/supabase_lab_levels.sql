-- Per-level lab completion. Run this in the Supabase SQL editor.
-- Adds a `levels` column to user_progress that records which difficulty levels
-- (low/medium/high) a user has solved for each lab. A lab is only marked
-- status='completed' once all three are present; score accumulates per level
-- (low = 3, medium = 3, high = lab points − 6).
--
-- Safe to run more than once. Existing completed rows keep working: the server
-- treats a status='completed' row with an empty `levels` as all three solved.

alter table public.user_progress
  add column if not exists levels jsonb not null default '[]'::jsonb;

-- Existing table-level grants (authenticated + service_role from
-- supabase_user_progress_grants.sql) already cover new columns; no extra grant
-- needed. RLS policies are unchanged.
