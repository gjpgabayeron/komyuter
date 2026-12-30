import { and, asc, desc, eq } from "drizzle-orm";
import {
  assignRoleSchema,
  canAssignRole,
  canManageRole,
  inviteAccountSchema,
  setAccountStatusSchema,
} from "@komyuter/shared";
import type { AppDeps, AppInstance } from "./app";
import {
  accountInactive,
  conflict,
  forbidden,
  internal,
  notFound,
} from "./errors";
import { adminUsers, roles } from "../db/schema";
import { adminAccountSelection } from "../db/queries";
import {
  accountSummaryOf,
  authorityOf,
  effectivePermissions,
} from "../domain/authorization";
import { AuthCodedError } from "../config/auth";
import { identityOf, listAllIdentities } from "../domain/identity";
import { extractBearerToken } from "./auth";
import { generateTemporaryPassword } from "../domain/temporary-password";

/**
 * Account provisioning (M2a, server only — the surfaces are M2b).
 *
 * Every route is behind `ADMIN_MANAGE`, reads included: the Account list is the
 * access model. An Account is invite-only by construction: there is no
 * self-signup, and `createUser` runs with the service-role key. The caller
 * supplies an email and a Role; the server generates the Temporary Password and
 * returns it once (ADR-0019 §10). No email is sent.
 */
export async function registerAccounts(
  app: AppInstance,
  deps: AppDeps,
): Promise<void> {
  const { db, auth } = deps;

  app.get("/accounts", { config: { permission: "ADMIN_MANAGE" } }, async () => {
    const rows = await db
      .select(adminAccountSelection)
      .from(adminUsers)
      .innerJoin(roles, eq(adminUsers.role_id, roles.role_id))
      .orderBy(desc(roles.position), asc(adminUsers.user_id));

    const identities = await listAllIdentities(auth);
    return {
      success: true,
      data: rows.map((row) =>
        accountSummaryOf(
          {
            ...row,
            permissions: effectivePermissions(
              row.isSuperAdmin,
              row.rolePermissions,
            ),
          },
          identities.get(row.userId) ?? {
            email: "",
            name: "",
            lastSignInAt: null,
          },
        ),
      ),
    };
  });

  app.post(
    "/accounts",
    {
      schema: { body: inviteAccountSchema },
      config: { permission: "ADMIN_MANAGE" },
    },
    async (request, reply) => {
      const account = request.adminAccount;
      if (!account) {
        throw forbidden("Missing Account");
      }
      const input = request.body;

      const [role] = await db
        .select()
        .from(roles)
        .where(eq(roles.role_id, input.roleId))
        .limit(1);
      if (!role) {
        throw notFound(`Role ${input.roleId} not found`);
      }
      if (!canManageRole(authorityOf(account), role)) {
        throw forbidden(
          "You may only assign a Role below your own position and within your own Permissions",
        );
      }

      // Generated here, never accepted from the client, and returned exactly
      // once: the invite response is the only place the value ever appears.
      const temporaryPassword = generateTemporaryPassword();
      const actorToken = extractBearerToken(request) ?? "";
      let identity;
      try {
        identity = await auth.createUser(actorToken, {
          email: input.email,
          password: temporaryPassword,
          name: "",
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "unknown error";
        if (
          (error instanceof AuthCodedError && error.code === "email_exists") ||
          /already.*(registered|exists)/i.test(message)
        ) {
          throw conflict("An Account with that email already exists");
        }
        throw internal(`Could not create the Account: ${message}`);
      }

      try {
        await db.insert(adminUsers).values({
          user_id: identity.id,
          role_id: role.role_id,
          // The generated password is a handover, not a credential: the Account
          // is held on the change screen until it replaces it (ADR-0019 §4).
          must_change_password: true,
        });
      } catch (insertError) {
        // Do not leave an auth identity with no Account behind it. If the
        // compensating delete also fails, name the remedy: the identity blocks
        // the email until the repair command removes it (A8).
        // The auth service rejects when the compensating delete fails; that
        // rejection (not a resolved error field) decides whether the identity
        // survived (RA-12).
        const cleanupFailed = await auth
          .deleteUser(actorToken, identity.id)
          .then(
            () => false,
            () => true,
          );
        if (cleanupFailed) {
          throw internal(
            `The Account row could not be created and its identity could not be removed. ` +
              `Run \`pnpm --filter server repair:orphans -- --delete ${input.email}\` before inviting that email again.`,
          );
        }
        throw insertError;
      }

      return reply.code(201).send({
        success: true,
        data: {
          account: accountSummaryOf(
            {
              userId: identity.id,
              roleId: role.role_id,
              roleName: role.name,
              position: role.position,
              rolePermissions: role.permissions,
              permissions: effectivePermissions(false, role.permissions),
              isSuperAdmin: false,
              isActive: true,
              mustChangePassword: true,
            },
            identityOf(identity),
          ),
          temporaryPassword,
        },
      });
    },
  );

  app.put(
    "/accounts/:userId/role",
    {
      schema: { body: assignRoleSchema },
      config: { permission: "ADMIN_MANAGE" },
    },
    async (request) => {
      const actor = request.adminAccount;
      if (!actor) {
        throw forbidden("Missing Account");
      }
      const { userId } = request.params as { userId: string };
      const { roleId } = request.body;

      if (userId === actor.userId) {
        throw forbidden("You cannot change your own Role");
      }

      const [current] = await db
        .select(adminAccountSelection)
        .from(adminUsers)
        .innerJoin(roles, eq(adminUsers.role_id, roles.role_id))
        .where(eq(adminUsers.user_id, userId))
        .limit(1);
      if (!current) {
        throw notFound(`Account ${userId} not found`);
      }
      if (current.isSuperAdmin) {
        throw forbidden("The Super Admin Role cannot be changed");
      }
      if (!current.isActive) {
        throw accountInactive(
          "Reactivate the Account before changing its Role",
        );
      }

      const [target] = await db
        .select()
        .from(roles)
        .where(eq(roles.role_id, roleId))
        .limit(1);
      if (!target) {
        throw notFound(`Role ${roleId} not found`);
      }

      if (
        !canAssignRole(authorityOf(actor), target, {
          position: current.position,
          permissions: current.rolePermissions,
        })
      ) {
        throw forbidden(
          "You may only assign a Role below your own position and within your own Permissions",
        );
      }

      const [updated] = await db
        .update(adminUsers)
        .set({ role_id: target.role_id })
        .where(
          and(
            eq(adminUsers.user_id, userId),
            // A4: compare-and-swap the observed lifecycle. A concurrent Role
            // change or deactivation must conflict, never be silently undone.
            eq(adminUsers.role_id, current.roleId),
            eq(adminUsers.is_active, current.isActive),
          ),
        )
        .returning({ userId: adminUsers.user_id });
      if (!updated) {
        throw conflict(
          "This Account changed while you were editing it. Reload and try again.",
        );
      }

      const identity = await auth.getIdentity(updated?.userId ?? userId);

      return {
        success: true,
        data: accountSummaryOf(
          {
            userId: updated?.userId ?? userId,
            roleId: target.role_id,
            roleName: target.name,
            position: target.position,
            rolePermissions: target.permissions,
            permissions: effectivePermissions(false, target.permissions),
            isSuperAdmin: false,
            isActive: current.isActive,
            mustChangePassword: current.mustChangePassword,
          },
          identityOf(identity),
        ),
      };
    },
  );

  /**
   * Deactivate or reactivate an Account (ADR-0019 §1–2).
   *
   * Deactivation is the whole lifecycle: the identity and the Role stay, and a
   * live session stops being honoured on its next request because the guard
   * re-reads `is_active`. The refusals are the same reach the Role surfaces and
   * the force reset enforce, never a second rule: the acting Account may not
   * deactivate itself, no one may deactivate the Super Admin, and the target's
   * **current** Role must be strictly below the actor's position and within its
   * Permission set (`canManageRole`) — with the `protect_super_admin` trigger as
   * the structural backstop.
   */
  app.put(
    "/accounts/:userId/status",
    {
      schema: { body: setAccountStatusSchema },
      config: { permission: "ADMIN_MANAGE" },
    },
    async (request) => {
      const actor = request.adminAccount;
      if (!actor) {
        throw forbidden("Missing Account");
      }
      const { userId } = request.params as { userId: string };
      const { isActive } = request.body;

      if (userId === actor.userId) {
        throw forbidden("You cannot change your own Account status");
      }

      const [current] = await db
        .select(adminAccountSelection)
        .from(adminUsers)
        .innerJoin(roles, eq(adminUsers.role_id, roles.role_id))
        .where(eq(adminUsers.user_id, userId))
        .limit(1);
      if (!current) {
        throw notFound(`Account ${userId} not found`);
      }
      if (current.isSuperAdmin && !isActive) {
        throw forbidden("The Super Admin cannot be deactivated");
      }
      if (
        !canManageRole(authorityOf(actor), {
          position: current.position,
          permissions: current.rolePermissions,
        })
      ) {
        throw forbidden(
          "You may only change the status of an Account below your own position and within your own Permissions",
        );
      }

      if (!current.isActive && !isActive) {
        throw accountInactive("The Account is already deactivated");
      }

      const [updated] = await db
        .update(adminUsers)
        .set({ is_active: isActive })
        .where(
          and(
            eq(adminUsers.user_id, userId),
            // A4: the write is valid only against the lifecycle we checked.
            eq(adminUsers.role_id, current.roleId),
            eq(adminUsers.is_active, current.isActive),
          ),
        )
        .returning({ userId: adminUsers.user_id });
      if (!updated) {
        throw conflict(
          "This Account changed while you were editing it. Reload and try again.",
        );
      }

      const identity = await auth.getIdentity(userId);

      return {
        success: true,
        data: accountSummaryOf(
          {
            userId: current.userId,
            roleId: current.roleId,
            roleName: current.roleName,
            position: current.position,
            rolePermissions: current.rolePermissions,
            permissions: effectivePermissions(
              current.isSuperAdmin,
              current.rolePermissions,
            ),
            isSuperAdmin: current.isSuperAdmin,
            isActive,
            mustChangePassword: current.mustChangePassword,
          },
          identityOf(identity),
        ),
      };
    },
  );

  /**
   * Force a password reset on another Account within reach (ADR-0019 §5, §13–14).
   *
   * The reach is the same `canManageRole` the Role surfaces already enforce,
   * applied to the target's **current** Role — strictly below the actor's Role
   * Position and within its Permission set — never a second rule. Two rows are
   * always refused: the acting Account (the self-service change is its only path,
   * §12) and the Super Admin (unreachable by anyone, including itself).
   *
   * The replacement is a server-generated Temporary Password, returned here and
   * nowhere else. Setting `must_change_password` — and, because a password
   * update ends every existing session, replacing the
   * credential — revokes the target's live session at its next request and holds
   * it on the change screen until it picks its own password.
   */
  app.post(
    "/accounts/:userId/password-reset",
    { config: { permission: "ADMIN_MANAGE" } },
    async (request) => {
      const actor = request.adminAccount;
      if (!actor) {
        throw forbidden("Missing Account");
      }
      const { userId } = request.params as { userId: string };

      if (userId === actor.userId) {
        throw forbidden(
          "You cannot reset your own password; change it from the account menu instead",
        );
      }

      const [current] = await db
        .select(adminAccountSelection)
        .from(adminUsers)
        .innerJoin(roles, eq(adminUsers.role_id, roles.role_id))
        .where(eq(adminUsers.user_id, userId))
        .limit(1);
      if (!current) {
        throw notFound(`Account ${userId} not found`);
      }
      if (current.isSuperAdmin) {
        throw forbidden("The Super Admin's password cannot be reset");
      }
      if (!current.isActive) {
        throw accountInactive(
          "Reactivate the Account before resetting its password",
        );
      }
      if (
        !canManageRole(authorityOf(actor), {
          position: current.position,
          permissions: current.rolePermissions,
        })
      ) {
        throw forbidden(
          "You may only reset the password of an Account below your own position and within your own Permissions",
        );
      }

      // Generated here, never accepted from the client, and returned exactly
      // once: this response is the only place the value ever appears.
      const temporaryPassword = generateTemporaryPassword();

      // A5: set the flag BEFORE replacing the credential. If the credential
      // write fails, the Account keeps a password it knows and the observed
      // flag is restored; the reverse order would lock it out with a temporary
      // password nobody was told (and no forced-change screen).
      const flagged = await db
        .update(adminUsers)
        .set({ must_change_password: true })
        .where(
          and(
            eq(adminUsers.user_id, userId),
            eq(adminUsers.role_id, current.roleId),
            eq(adminUsers.is_active, current.isActive),
          ),
        )
        .returning({ userId: adminUsers.user_id });
      if (flagged.length === 0) {
        // RA-11: the Account changed (role or status) between the read and the
        // write; refuse instead of resetting a credential for a stale view.
        throw conflict(
          "This Account changed while you were editing it. Reload and try again.",
        );
      }

      const actorToken = extractBearerToken(request) ?? "";
      try {
        await auth.setUserPassword(actorToken, userId, temporaryPassword);
      } catch (error) {
        await db
          .update(adminUsers)
          .set({ must_change_password: current.mustChangePassword })
          .where(eq(adminUsers.user_id, userId));
        throw internal(
          `Could not reset the password: ${error instanceof Error ? error.message : "unknown error"}`,
        );
      }

      const identity = await auth.getIdentity(userId);

      return {
        success: true,
        data: {
          account: accountSummaryOf(
            {
              userId: current.userId,
              roleId: current.roleId,
              roleName: current.roleName,
              position: current.position,
              rolePermissions: current.rolePermissions,
              permissions: effectivePermissions(
                current.isSuperAdmin,
                current.rolePermissions,
              ),
              isSuperAdmin: current.isSuperAdmin,
              isActive: current.isActive,
              mustChangePassword: true,
            },
            identityOf(identity),
          ),
          temporaryPassword,
        },
      };
    },
  );
}
