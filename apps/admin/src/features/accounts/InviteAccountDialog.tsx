import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import type { InviteAccountResponse } from "@komyuter/shared";
import { KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { QueryError } from "@/components/shared/QueryError";
import { useInviteAccount, useRolesQuery } from "./queries";
import { assignableRoles, type RoleActor } from "./roles";
import { TemporaryPasswordPanel } from "./TemporaryPasswordPanel";

interface InviteAccountDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The acting Account — the picker offers only the Roles it may assign. */
  actor: RoleActor;
}

/**
 * Invite an Account by email and Role (ADR-0019 §10, US4–5).
 *
 * The password is never typed here: the server generates the Temporary Password
 * and returns it once, so this dialog has two states — the form, then the
 * handover. The second state is the only place the value is ever visible, and
 * closing the dialog discards it for good.
 */
export function InviteAccountDialog({
  open,
  onOpenChange,
  actor,
}: InviteAccountDialogProps) {
  const roles = useRolesQuery();
  const invite = useInviteAccount();

  const [email, setEmail] = useState("");
  const [roleId, setRoleId] = useState("");
  const [issued, setIssued] = useState<InviteAccountResponse | null>(null);

  // Only the Roles this actor may assign: strictly below its position and
  // within its Permission set, decided by the shared policy.
  const options = useMemo(
    () => assignableRoles(actor, roles.data ?? []),
    [actor, roles.data],
  );

  useEffect(() => {
    if (!open) return;
    setEmail("");
    setRoleId("");
    setIssued(null);
  }, [open]);

  // A8: the picker starts empty on purpose. Defaulting to the first catalogued
  // assignable Role made the most privileged offer the path of least
  // resistance; the inviter must choose one deliberately.

  const noAssignableRoles =
    !roles.isLoading && !roles.isError && options.length === 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (invite.isPending || !email.trim() || !roleId) return;
    try {
      setIssued(await invite.mutateAsync({ email: email.trim(), roleId }));
    } catch {
      // The mutation's onError shows the refusal (duplicate email, reach).
    }
  };

  const close = (acknowledged = false) => {
    // A1: while the invite is in flight the password does not exist yet. A
    // dismissal here would discard the only copy the moment it arrives.
    if (invite.isPending) return;
    // RA-08: once the Temporary Password is on screen, only the explicit Done
    // action may discard it. Escape, the backdrop and the X all route here.
    if (issued && !acknowledged) return;
    setIssued(null);
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          close();
          return;
        }
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        {issued ? (
          <div>
            <DialogHeader>
              <DialogTitle>Temporary Password</DialogTitle>
              <DialogDescription>
                Hand this to {issued.account.email}. It is shown once and cannot
                be shown again.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3 py-3">
              <TemporaryPasswordPanel
                temporaryPassword={issued.temporaryPassword}
              />
              <p className="text-muted-foreground text-xs">
                {issued.account.email} was invited as {issued.account.role.name}
                .
              </p>
            </div>
            <DialogFooter>
              <Button type="button" onClick={() => close(true)}>
                Done
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={submit}>
            <DialogHeader>
              <DialogTitle>Invite Account</DialogTitle>
              <DialogDescription>
                The server generates the Temporary Password; you will see it
                once, here, and never again.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3 py-3">
              <div className="space-y-1.5">
                <Label htmlFor="invite-email">Email</Label>
                <Input
                  id="invite-email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="plotter@komyuter.ph"
                  autoComplete="off"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="invite-role">Role</Label>
                <select
                  id="invite-role"
                  value={roleId}
                  onChange={(event) => setRoleId(event.target.value)}
                  disabled={
                    roles.isLoading || roles.isError || noAssignableRoles
                  }
                  className="border-border bg-muted h-8 w-full rounded-md border px-2 text-sm"
                  required
                >
                  {roles.isLoading && <option value="">Loading Roles…</option>}
                  {noAssignableRoles && (
                    <option value="">No Role is yours to assign</option>
                  )}
                  {!roles.isLoading && !roles.isError && !noAssignableRoles && (
                    <option value="" disabled>
                      Select a Role
                    </option>
                  )}
                  {options.map((role) => (
                    <option key={role.roleId} value={role.roleId}>
                      {role.name} (position {role.position})
                    </option>
                  ))}
                </select>
                {roles.isError && (
                  <QueryError
                    compact
                    title="Could not load Roles."
                    onRetry={() => void roles.refetch()}
                  />
                )}
                {noAssignableRoles ? (
                  <p className="text-xs text-amber-700">
                    Every Role sits at or above your position, or grants a
                    Permission you do not hold.
                  </p>
                ) : (
                  <p className="text-muted-foreground text-xs">
                    Only Roles below your own position and within your
                    Permissions are offered.
                  </p>
                )}
              </div>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => close()}
                disabled={invite.isPending}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  invite.isPending ||
                  noAssignableRoles ||
                  !email.trim() ||
                  !roleId
                }
              >
                <KeyRound className="size-3.5" />
                {invite.isPending ? "Inviting…" : "Invite"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
