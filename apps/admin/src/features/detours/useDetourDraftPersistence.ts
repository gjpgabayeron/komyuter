import { useEffect, useRef } from "react";
import { useAuth } from "@/features/auth/auth";
import {
  detourEditor,
  offerDetourDraft,
  openSession,
  sessionState,
  useSessionStore,
} from "@/features/routes/workspace/editing";
import { loadDetourSessionDraft, persistDetourDraft } from "./detourDraft";

/**
 * Keeps the open detour draft in the per-Account, per-Direction slot as the
 * session serialization (US4), and offers a stored draft the first time an
 * editor opens on a slot that has one. The offer itself is shown by
 * `DetourGroup`; the payload is the whole session (working document, base
 * identity and the open preview), so a reload can rebuild the transaction.
 */
export function useDetourDraftPersistence(): void {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const offered = useRef<string | null>(null);

  useEffect(() => {
    if (!userId) return;
    const sync = () => {
      const view = detourEditor();
      const session = openSession(sessionState());
      if (!view || !session) return;
      const directionId = session.documentId;
      const editId = view.editDetourId?.value ?? null;
      const key = `${directionId}:${editId ?? "new"}:${view.detourId.value}`;
      if (offered.current !== key) {
        offered.current = key;
        if (loadDetourSessionDraft(userId, directionId, editId) !== null) {
          offerDetourDraft();
        }
      }
      persistDetourDraft(userId, directionId);
    };
    sync();
    return useSessionStore.subscribe(sync);
  }, [userId]);
}
