# Supabase schema

This directory is the reproducible database contract for the Mini App.

For a new empty project, run `schema.sql` once and then run every file in
`migrations/` in numeric order. **Do not run `schema.sql` against an existing
project.** For the existing `itvirexpgztwivqavpxt` project, run migrations
`001` through `004` in numeric order. Migration `001` contains the explicit
legacy-column conversion required by that project. Every migration is written
to be safe to retry, but it should still be tested on a staging project first.

The backend uses only the Supabase `service_role` key. Browser roles (`anon`
and `authenticated`) receive no direct table or RPC access. Never expose the
service-role key in JavaScript or Telegram WebView configuration.

After applying migrations:

1. Run the Supabase Security Advisor and Performance Advisor.
2. Call `/ready` and confirm HTTP 200.
3. Send a validation-only sync, then one small full snapshot.
4. Verify `sync_runs` and compare catalog counts before enabling scheduled sync.

`002_atomic_catalog_snapshot.sql` is required before deploying the matching
application code: full snapshots now call `apply_catalog_snapshot` instead of
performing multiple independent REST writes.

`004_security_analytics_hardening.sql` removes the duplicate analytics trigger,
repairs derived analytics counters, closes legacy public objects, adds missing
primary keys and foreign-key indexes, and removes known duplicate indexes.

`009_chapter_extras.sql` (v265): apply before deploying v265. Adds the boolean
`chapters.is_extra` and creates the atomic `apply_catalog_snapshot_v2` RPC.
The previous RPC is retained for rollback compatibility. Then run a full CRM
sync with Chapters.IsExtra and the new date fields. Existing rows default to
false until the CRM marks them. No read history, subscriptions, or entitlements
are deleted by the migration.
