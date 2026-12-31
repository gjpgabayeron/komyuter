import { Pool } from "pg";
import { loadDatabaseUrl } from "../config/env";

/**
 * Lists (and optionally deletes) auth identities that have no Account row.
 *
 * An invite creates the identity first and the Account row second; if the
 * compensating delete also fails, the email is left blocked by an identity no
 * Account owns (A8). This is the manual escape hatch: it is read-only by
 * default, prints every orphan, and only deletes with `--delete`.
 *
 *   pnpm --filter server repair:orphans
 *   pnpm --filter server repair:orphans -- --delete someone@example.com
 */
async function main(): Promise<void> {
  const deleteRequested = process.argv.includes("--delete");
  const emailFilter = process.argv
    .slice(2)
    .find((arg) => !arg.startsWith("--"))
    ?.trim()
    .toLowerCase();

  const pool = new Pool({ connectionString: loadDatabaseUrl() });
  try {
    const { rows } = await pool.query<{ id: string; email: string | null }>(
      emailFilter
        ? `select u.id, u.email from "user" u
           left join admin_users a on a.user_id = u.id
           where a.user_id is null and lower(u.email) = $1
           order by u.email`
        : `select u.id, u.email from "user" u
           left join admin_users a on a.user_id = u.id
           where a.user_id is null
           order by u.email`,
      emailFilter ? [emailFilter] : undefined,
    );
    const orphans = rows.map((row) => ({ id: row.id, email: row.email ?? "" }));

    if (orphans.length === 0) {
      console.log("No orphan identities found.");
      return;
    }

    console.log(
      `${orphans.length} orphan identit${orphans.length === 1 ? "y" : "ies"} (no Account row):`,
    );
    for (const orphan of orphans) {
      console.log(`  ${orphan.id}  ${orphan.email || "(no email)"}`);
    }

    if (!deleteRequested) {
      console.log("\nRe-run with --delete to remove them.");
      return;
    }

    // FK order: sessions and accounts reference the user row (no cascade in
    // the 0021/0022 DDL), so children go first.
    for (const orphan of orphans) {
      await pool.query('delete from session where "userId" = $1', [orphan.id]);
      await pool.query('delete from account where "userId" = $1', [orphan.id]);
      await pool.query('delete from "user" where id = $1', [orphan.id]);
      console.log(`Deleted ${orphan.email || orphan.id}.`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
