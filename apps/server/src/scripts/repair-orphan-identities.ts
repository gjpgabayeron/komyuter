import { loadEnv } from "../config/env";
import { createSupabaseAdmin } from "../config/supabase";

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
const PER_PAGE = 1000;

async function main(): Promise<void> {
  const env = loadEnv();
  const supabase = createSupabaseAdmin(
    env.SUPABASE_URL,
    env.SUPABASE_SERVICE_ROLE_KEY,
  );

  const deleteRequested = process.argv.includes("--delete");
  const emailFilter = process.argv
    .slice(2)
    .find((arg) => !arg.startsWith("--"))
    ?.trim()
    .toLowerCase();

  const accountIds = new Set<string>();
  const { data: accountRows, error: accountError } = await supabase
    .from("admin_users")
    .select("user_id");
  if (accountError) throw accountError;
  for (const row of accountRows ?? []) {
    const id = (row as { user_id?: unknown }).user_id;
    if (typeof id === "string") accountIds.add(id);
  }

  const orphans: Array<{ id: string; email: string }> = [];
  for (let page = 1; ; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({
      page,
      perPage: PER_PAGE,
    });
    if (error) throw error;
    const users = data?.users ?? [];
    for (const user of users) {
      const email = user.email ?? "";
      if (accountIds.has(user.id)) continue;
      if (emailFilter && email.toLowerCase() !== emailFilter) continue;
      orphans.push({ id: user.id, email });
    }
    if (users.length < PER_PAGE) break;
  }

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

  for (const orphan of orphans) {
    const { error } = await supabase.auth.admin.deleteUser(orphan.id);
    if (error) throw error;
    console.log(`Deleted ${orphan.email || orphan.id}.`);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
