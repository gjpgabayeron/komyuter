-- Migration 0020: an inactive Account can never be the Super Admin (A3).
--
-- Decision: docs/adr/0019-authorization-model.md §6, extended by the M2d
-- audit finding A3 in docs/audits/2026-12-05-admin-state-machines.md.
--
-- The ownership guards in 0007/0008 only inspected `OLD`, so they protected
-- an owner that already existed but said nothing about the row being written.
-- Two paths escaped: promoting a Deactivated Account (the script and the
-- domain helper never read `is_active`), and inserting an owner row directly.
-- An inactive owner is unrecoverable — it cannot sign in to reactivate itself,
-- and no Account below it can reach it.
--
-- The invariant is now stated on NEW, which covers INSERT and UPDATE alike,
-- and the trigger fires on INSERT as well. The check sits after the DELETE
-- branch because INSERT has no OLD record. Expand-only: the function is
-- replaced in place and the trigger re-created under the same name.

CREATE OR REPLACE FUNCTION "protect_super_admin"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		IF OLD."is_super_admin" THEN
			RAISE EXCEPTION 'The Super Admin cannot be deleted';
		END IF;
		RETURN OLD;
	END IF;

	IF NEW."is_super_admin" AND NEW."is_active" IS DISTINCT FROM true THEN
		RAISE EXCEPTION 'An inactive Account cannot be the Super Admin';
	END IF;

	IF TG_OP = 'UPDATE' AND OLD."is_super_admin" THEN
		IF NEW."is_super_admin" IS DISTINCT FROM true THEN
			RAISE EXCEPTION 'The Super Admin cannot be demoted';
		END IF;
		IF NEW."user_id" IS DISTINCT FROM OLD."user_id" THEN
			RAISE EXCEPTION 'The Super Admin identity is immutable';
		END IF;
		IF NEW."role_id" IS DISTINCT FROM OLD."role_id" THEN
			RAISE EXCEPTION 'The Super Admin Role cannot be changed';
		END IF;
		IF NEW."is_active" IS DISTINCT FROM true THEN
			RAISE EXCEPTION 'The Super Admin cannot be deactivated';
		END IF;
	END IF;

	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER "admin_users_protect_super_admin"
	BEFORE INSERT OR UPDATE OR DELETE ON "admin_users"
	FOR EACH ROW EXECUTE FUNCTION "protect_super_admin"();
