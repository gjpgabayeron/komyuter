-- RETIRED in PR-C (Railway Postgres cutover): this migration used to add the
-- admin_users.user_id foreign key to Supabase Auth's "auth"."users" table.
-- On Railway there is no auth schema: migration 0022 adds the same guarantee
-- against Better Auth's "user" table (admin_users_user_id_user_id_fk). The
-- statement is removed; the file stays as the historical record and keeps its
-- number so the chain numbering is unchanged. Already-migrated Supabase
-- databases are not rewritten — this chain is the one new Railway databases
-- replay.

select 1;
