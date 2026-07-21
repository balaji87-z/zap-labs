# Legacy Supabase migrations (superseded)

These piecemeal migrations have been **superseded by the single canonical `supabase_setup.sql`**
at the repo root — run that one file in the Supabase SQL editor and it builds/secures every table
(`users`, `user_progress`, `user_wallet`, `user_unlocks`, `audit_logs`) + the signup trigger +
the coin back-fill (idempotent & non-destructive).

They are kept here only for history / to show how the schema evolved. **Do not run these** on a
fresh project — use `../../supabase_setup.sql`.

| file | what it originally added |
|------|--------------------------|
| `supabase_user_progress_grants.sql` | `service_role` grants on `user_progress` (fixed points not persisting) |
| `supabase_lab_levels.sql` | the `levels` jsonb column for per-level scoring |
| `supabase_audit_logs.sql` | the `audit_logs` table + client-insert policy |
| `supabase_zap_coins.sql` | `user_wallet` + `user_unlocks` + the 200-coin back-fill |
| `supabase_user_progress_lockdown.sql` | RLS lockdown (select-own; all writes via the server) |
