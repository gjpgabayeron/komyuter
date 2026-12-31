import { Pool } from "pg";
import { loadDatabaseUrl } from "../config/env";
import { promoteOwner } from "../domain/owner-promotion";

/**
 * One-off owner promotion for an environment that predates migration 0007.
 *
 * The migration backfills every existing Account to the seeded Administrator
 * Role, but it deliberately does not guess who the owner is — `admin_users` had
 * no timestamp to order by, and committing an email into SQL would be wrong for
 * every environment but one. This script marks the named Account with the
 * ownership property; it is idempotent and refuses to invent an Account.
 *
 * Run with `pnpm --filter server promote:owner` and OWNER_EMAIL plus DATABASE_URL:
 *   OWNER_EMAIL, DATABASE_URL
 *
 * On a brand-new environment, `bootstrap:owner` already writes the flag, so this
 * script is only for the existing staging Account.
 */
async function main(): Promise<void> {
  const email = process.env.OWNER_EMAIL?.trim();
  if (!email) {
    throw new Error("OWNER_EMAIL is required");
  }

  const pool = new Pool({ connectionString: loadDatabaseUrl() });
  try {
    const result = await promoteOwner({ pool, email });
    switch (result) {
      case "missing-identity":
        throw new Error(
          `No auth identity for ${email}. Run bootstrap:owner first, or create the identity.`,
        );
      case "missing-account":
        throw new Error(
          `${email} has no Account row. Run bootstrap:owner first.`,
        );
      case "inactive-account":
        throw new Error(
          `${email} is deactivated. Reactivate the Account before promoting it to Super Admin.`,
        );
      case "already":
        console.log(`${email} is already the Super Admin.`);
        break;
      case "promoted":
        console.log(`Promoted ${email} to Super Admin.`);
        break;
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
