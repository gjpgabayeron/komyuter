import type { AccountSummary } from "@komyuter/shared";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useSetAccountStatus } from "./queries";
import type { RoleActor } from "./roles";
import { statusConfirmStale, type AccountLifecycleAction } from "./status";

interface AccountStatusDialogProps {
  /** The Account pending a status change; null hides the dialog. */
  account: AccountSummary | null;
  action: AccountLifecycleAction | null;
  /** The same Account as the list holds it now (null once it is gone). */
  current: AccountSummary | null;
  /** The acting Account, to re-derive whether the action still applies. */
  actor: RoleActor;
  onOpenChange: (open: boolean) => void;
}

/**
 * Confirmation for the one lifecycle change an Account row offers
 * (ADR-0019 §1–2). Deactivation keeps the identity and the Role and ends the
 * Account's access on its next request — it is not a deletion, and the
 * dashboard offers no such action. A server refusal (self, the Super Admin)
 * surfaces as an error toast; the list only changes on success.
 */
export function AccountStatusDialog({
  account,
  action,
  current,
  actor,
  onOpenChange,
}: AccountStatusDialogProps) {
  const setStatus = useSetAccountStatus();
  const pending = setStatus.isPending;
  const open = account !== null && action !== null;
  const deactivating = action === "deactivate";

  const handleConfirm = async () => {
    if (!account || !action || pending) {
      return;
    }
    // The row was captured when the dialog opened. If the live row no longer
    // offers this action (flipped, out of reach, gone), writing the reviewed
    // intent would apply it to a state the operator never saw — refuse instead.
    if (statusConfirmStale(action, current, actor)) {
      toast.error(
        "This Account changed since the dialog opened. Review the row and try again.",
      );
      onOpenChange(false);
      return;
    }
    try {
      await setStatus.mutateAsync({
        userId: account.userId,
        isActive: !deactivating,
      });
      onOpenChange(false);
    } catch {
      // M31: keep the dialog open on a refusal; the mutation toast explains
      // why, and the operator can cancel deliberately.
    }
  };

  // M29: a pending destructive request must not be dismissible — the write
  // still lands, and a late resolution would close a newer dialog.
  const handleOpenChange = (next: boolean) => {
    if (!next && pending) return;
    onOpenChange(next);
  };

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {deactivating ? "Deactivate" : "Reactivate"}{" "}
            {account?.name || account?.email}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {deactivating
              ? "Their identity and Role are kept, but they will be signed out on their next request and cannot sign in again until reactivated."
              : "They will be able to sign in again with the same Role."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant={deactivating ? "destructive" : "default"}
            onClick={handleConfirm}
            disabled={pending}
          >
            {pending
              ? deactivating
                ? "Deactivating…"
                : "Reactivating…"
              : deactivating
                ? "Deactivate"
                : "Reactivate"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
