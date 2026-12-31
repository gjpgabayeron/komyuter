import { eq } from "drizzle-orm";
import { changePasswordSchema } from "@komyuter/shared";
import type { AppDeps, AppInstance } from "./app";
import { forbidden, internal, validationError } from "./errors";
import { adminUsers } from "../db/schema";
import { extractBearerToken } from "./auth";

/**
 * `POST /api/auth/password` — self-service password change, and the second of
 * the two routes a Forced Password Change admits (ADR-0019 §11 and §12).
 *
 * The current password is re-authenticated with the auth service before anything is
 * replaced: a bearer token proves a session, not that the caller knows the
 * credential, and this action re-credentials the Account. A wrong current
 * password is refused with the envelope's validation code — deliberately not
 * `401`, which the SPA treats as an expired session and answers by throwing the
 * token away — and nothing changes.
 *
 * Replacing the password does not merely invalidate the credential: the
 * identity provider ends every session the Account has (verified against the
 * installed stack), so the action signs the caller in again and answers with
 * that session. Without it a successful change would sign the Account out of the
 * tab it was made in, and the SPA could not resume the page it was on.
 */
export async function registerPasswordChange(
  app: AppInstance,
  deps: AppDeps,
): Promise<void> {
  const { db, auth } = deps;

  app.post(
    "/api/auth/password",
    {
      schema: { body: changePasswordSchema },
      config: { passwordChangeAllowed: true },
    },
    async (request) => {
      const account = request.adminAccount;
      const email = request.authUser?.email;
      if (!account || !email) {
        throw forbidden("Missing Account");
      }
      const { currentPassword, newPassword } = request.body;

      // Re-authenticate the credential being replaced. The auth service also
      // re-checks the provider's own state, so a banned or deleted identity
      // cannot slip through on a stale token.
      if (!(await auth.verifyPassword(email, currentPassword))) {
        throw validationError("The current password is incorrect");
      }

      // Replacing the credential with itself would discharge the Forced
      // Password Change while the Temporary Password stayed in place (A2). The
      // SPA checks this too, but the server owns the invariant: a request that
      // skips the form must not clear the flag.
      if (newPassword === currentPassword) {
        throw validationError(
          "The new password must be different from the current password",
        );
      }

      try {
        await auth.replacePassword(
          extractBearerToken(request) ?? "",
          account.userId,
          newPassword,
          currentPassword,
        );
      } catch (error) {
        throw internal(
          `Could not change the password: ${error instanceof Error ? error.message : "unknown error"}`,
        );
      }

      // Only once the credential really changed: the flag means "a Temporary
      // Password is still in place", so clearing it early would lie.
      await db
        .update(adminUsers)
        .set({ must_change_password: false })
        .where(eq(adminUsers.user_id, account.userId));

      let accessToken: string;
      try {
        accessToken = await auth.issueToken(email, newPassword);
      } catch (error) {
        throw internal(
          `The password changed but a new session could not be issued: ${
            error instanceof Error ? error.message : "no session returned"
          }`,
        );
      }

      return {
        success: true,
        data: {
          access_token: accessToken,
          mustChangePassword: false,
        },
      };
    },
  );
}
