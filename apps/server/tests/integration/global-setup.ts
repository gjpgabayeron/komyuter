import { captureBaselineState, restoreBaselineState } from "./helpers";
import { destroyTestDatabase, recreateTestDatabase } from "./test-db";

/**
 * Runs once before the integration suite: recreates the dedicated test
 * database (`komyuter_test`) with the current migrations, then snapshots
 * the ids the suite can write to. The teardown (vitest's globalSetup
 * contract) restores the test database to exactly that baseline and DROPS
 * it — after testing, its pool is destroyed and the live dev database is
 * untouched.
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
  await recreateTestDatabase();
  const baseline = await captureBaselineState();
  return async () => {
    await restoreBaselineState(baseline);
    await destroyTestDatabase();
  };
}
