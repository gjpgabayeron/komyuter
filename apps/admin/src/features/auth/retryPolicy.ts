/**
 * Backoff for the automatic `/me` retry while the backend is unreachable (S3).
 *
 * The first retry is quick enough to feel automatic, then each failure doubles
 * the wait up to a ceiling so a down server is not hammered by a tab left open
 * overnight. `online` and a visible tab still retry immediately.
 */
export const RETRY_BASE_MS = 10_000;
export const RETRY_MAX_MS = 30_000;

export function retryDelayMs(attempt: number): number {
  const exponent = Math.max(0, Math.floor(attempt));
  return Math.min(RETRY_BASE_MS * 2 ** exponent, RETRY_MAX_MS);
}
