import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/**
 * L-5: the confirmation owns its own pending state. The plate stays open until
 * the delete answers, so a refusal has somewhere to be read, and the action is
 * disabled meanwhile rather than firing twice. The caller answers `true` only
 * when the delete actually landed.
 */
export function RouteDeleteDialog({
  open,
  routeName,
  onConfirm,
  onClose,
}: {
  open: boolean;
  routeName: string;
  onConfirm: () => Promise<boolean>;
  onClose: () => void;
}) {
  const [pending, setPending] = useState(false);

  const confirm = async (event: { preventDefault: () => void }) => {
    // The action would close the plate before the request resolves.
    event.preventDefault();
    if (pending) return;
    setPending(true);
    try {
      if (await onConfirm()) onClose();
    } finally {
      setPending(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <AlertDialogContent className="sm:max-w-sm">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete route?</AlertDialogTitle>
          <AlertDialogDescription>
            This permanently deletes “{routeName}” and its plotted stops from
            the database. This action can’t be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={(event) => void confirm(event)}
            disabled={pending}
          >
            {pending ? "Deleting…" : "Delete"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
