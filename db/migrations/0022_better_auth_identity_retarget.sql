-- Retarget identity storage from GoTrue (auth.users) to the Better Auth
-- tables created in 0021 (ADR-0035, PR-B). Appended only — 0002 and 0006
-- stay in place until PR-C rewrites the chain for the Railway cutover.
--
-- The Better Auth tables shipped with text ids in 0021; this migration
-- converts them to uuid so admin_users.user_id (uuid) can reference
-- "user"(id), restoring the "no Account without an identity" FK guarantee
-- inside this database. On every replay the BA tables are still empty, so
-- the type change is lossless. Existing GoTrue identities are backfilled
-- into "user" when an auth.users table is present (local/test replays);
-- on a fresh Railway database there is none and the guard skips the copy —
-- at cutover identities are recreated and force a password change there.
--> statement-breakpoint
alter table "public"."admin_users" drop constraint if exists "admin_users_user_id_auth_users_id_fk";--> statement-breakpoint
do $$
declare
  r record;
begin
  for r in
    select conname, conrelid::regclass::text as tbl
    from pg_constraint
    where contype = 'f'
      and conrelid in ('session'::regclass, 'account'::regclass)
  loop
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
  end loop;
end $$;--> statement-breakpoint
alter table "user" alter column "id" type uuid using "id"::uuid;--> statement-breakpoint
alter table "session" alter column "userId" type uuid using "userId"::uuid;--> statement-breakpoint
alter table "account" alter column "userId" type uuid using "userId"::uuid;--> statement-breakpoint
do $$
begin
  if to_regclass('auth.users') is not null then
    insert into "user" ("id", "name", "email", "emailVerified", "image", "createdAt", "updatedAt", "role", "banned", "banReason", "banExpires")
    select u.id, '', u.email, false, null, now(), now(), 'user', false, null, null
    from auth.users u
    where u.email is not null
    on conflict ("id") do nothing;
  end if;
end $$;--> statement-breakpoint
alter table "session" add constraint "session_userId_user_fk" foreign key ("userId") references "user" ("id");--> statement-breakpoint
alter table "account" add constraint "account_userId_user_fk" foreign key ("userId") references "user" ("id");--> statement-breakpoint
alter table "public"."admin_users" add constraint "admin_users_user_id_user_id_fk" foreign key ("user_id") references "user" ("id") on delete cascade;
