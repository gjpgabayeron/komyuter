import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useAuth } from "@/features/auth/auth";
import {
  clearDetourSessionDraft,
  loadDetourSessionDraft,
  restoreDetourSessionDraft,
} from "@/features/detours/detourDraft";
import { useDetoursQuery } from "@/features/routes/useRouteQueries";
import {
  closeDetourEditor,
  keepDetourAsNew,
  markDetourDraftHandled,
  openSession,
  setDetourActive,
  setDetourCommuterInstruction,
  setDetourDriverInstruction,
  setDetourLabel,
  swapDetourEntryExit,
  useDetourEditor,
  useDetourUiStore,
  useSessionStore,
} from "@/features/routes/workspace/editing";
import { coordsDistanceMeters } from "@komyuter/shared";
import { formatDistance } from "@/lib/coords";
import { formatAttributionName } from "@/features/routes/attribution";
import { DetailRow, DetailSection } from "@/components/shared/DetailList";

const PLACE_STEPS: Record<"entry" | "exit" | "waypoint", string> = {
  entry: "Click the MAIN route where the alternative path splits (split node).",
  exit: "Click the MAIN route where it rejoins — ahead of the split (merge node).",
  waypoint:
    "Click to add detour stops along the alternative path between the nodes.",
};

/**
 * The DetourGroup — the right property-panel surface for quick-mode detour
 * authoring (tool-driven from the action bar, exactly like the base route).
 * Reads the open detour transaction from the editing session; the loop rebuild
 * and snapping are effects owned by the session epoch. Save runs through
 * `validateDetourDraft` FIRST (T016) — the HTTP call only ever happens on a
 * fully valid composition (SC-014).
 */
export function DetourGroup() {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const view = useDetourEditor();
  const session = useSessionStore((s) => s.session);
  const directionId = openSession(session)?.documentId ?? null;
  const baseStops = openSession(session)?.working.stops ?? EMPTY_STOPS;
  const lastError = openSession(session)?.lastError ?? null;
  const snapDistanceMeters = useDetourUiStore((s) => s.snapDistanceMeters);
  const saving = useDetourUiStore((s) => s.saving);
  const deleted = useDetourUiStore((s) => s.deleted);
  const draftOffer = useDetourUiStore((s) => s.draftOffer);
  const { data: detours } = useDetoursQuery(directionId);
  const [discardOpen, setDiscardOpen] = useState(false);

  const editId = view?.editDetourId?.value ?? null;
  const baselineRow = useMemo(
    () => detours?.find((detour) => detour.detour_id === editId) ?? null,
    [detours, editId],
  );

  // Flanking stop names for the readout (entry/exit match direction stops).
  const flankLabels = useMemo(() => {
    if (!baseStops.length || !view?.entry || !view?.exit) return null;
    const near = (location: readonly [number, number]) =>
      baseStops.find(
        (stop) =>
          coordsDistanceMeters(stop.location, location as [number, number]) <
          60,
      )?.name ?? null;
    return {
      before: near(view.entry.coordinate),
      after: near(view.exit.coordinate),
    };
  }, [baseStops, view?.entry, view?.exit]);

  // Read the offered draft once per pending offer; the banner only needs
  // existence + the restore payload.
  const offeredDraft = useMemo(
    () =>
      draftOffer && directionId && userId
        ? loadDetourSessionDraft(userId, directionId, editId)
        : null,
    [draftOffer, directionId, editId, userId],
  );

  if (!view) return null;
  const mode = view.mode;
  const refusal = view.refusal;
  const warning = view.loopStatus === "error";

  return (
    <section aria-label="Alternative route">
      <fieldset disabled={saving} className="min-w-0 border-0 p-0">
        {/* Activation lives here (detour properties), not the list row. */}
        {editId !== null && (
          <div className="mt-2 flex items-center justify-between">
            <Label htmlFor="detour-active" className="text-xs">
              Active
            </Label>
            <Switch
              id="detour-active"
              checked={view.isActive}
              disabled={saving}
              onCheckedChange={setDetourActive}
            />
          </div>
        )}

        {draftOffer && offeredDraft && directionId && (
          <div
            role="status"
            className="mt-2 rounded-md border border-amber-500/50 bg-amber-50 px-2 py-1.5 text-xs"
          >
            You have an unsaved detour draft for this direction.
            <div className="mt-1 flex gap-2">
              <Button
                type="button"
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={() => {
                  if (!offeredDraft || !userId || !directionId) return;
                  restoreDetourSessionDraft(offeredDraft);
                  clearDetourSessionDraft(userId, directionId, editId);
                  markDetourDraftHandled();
                }}
              >
                Restore draft
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={() => setDiscardOpen(true)}
              >
                Discard
              </Button>
            </div>
          </div>
        )}

        <p className="text-muted-foreground mt-2 text-xs">
          {PLACE_STEPS[mode]}
        </p>

        {refusal !== null && (
          <div
            role="alert"
            className="border-destructive/40 bg-destructive/5 mt-2 rounded-md border px-2 py-1.5 text-xs"
          >
            {refusal.kind === "order" ? (
              <span>
                The merge node must come AFTER the split node along the route.
                <button
                  type="button"
                  onClick={swapDetourEntryExit}
                  className="text-foreground ml-1 font-semibold underline underline-offset-2"
                >
                  Swap split/merge
                </button>
              </span>
            ) : (
              <span>
                Split and merge are too close together — pick a merge further
                along the route.
              </span>
            )}
          </div>
        )}

        {baseStops.length === 0 && (
          <p className="text-muted-foreground mt-1 text-xs">
            Loading this direction’s stops…
          </p>
        )}

        {view.composeError !== null && (
          <p role="alert" className="text-destructive mt-2 text-xs">
            {view.composeError}
          </p>
        )}

        {snapDistanceMeters !== null && (
          <p className="text-muted-foreground mt-1.5 text-xs">
            Snap:{" "}
            {formatDistance(
              snapDistanceMeters,
              snapDistanceMeters < 1000 ? "m" : "km",
            )}{" "}
            from route
          </p>
        )}

        {warning && (
          <p className="mt-1.5 text-xs text-amber-600">
            Road following is unavailable — showing a straight line. Click the
            detour point again to retry.
          </p>
        )}

        <div className="mt-3 space-y-2">
          <div className="space-y-1">
            <Label htmlFor="detour-label" className="text-xs">
              Label
            </Label>
            <Input
              id="detour-label"
              value={view.label}
              onChange={(event) => setDetourLabel(event.target.value)}
              className="h-8"
              placeholder="Detour name shown to commuters"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="detour-commuter" className="text-xs">
              Passenger instruction
            </Label>
            <Input
              id="detour-commuter"
              value={view.commuterInstruction}
              onChange={(event) =>
                setDetourCommuterInstruction(event.target.value)
              }
              className="h-8"
              placeholder="e.g. Turn left at the market, rejoin after the bridge"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="detour-driver" className="text-xs">
              Driver instruction{" "}
              <span className="text-muted-foreground">(optional)</span>
            </Label>
            <Input
              id="detour-driver"
              value={view.driverInstruction}
              onChange={(event) =>
                setDetourDriverInstruction(event.target.value)
              }
              className="h-8"
              placeholder="Crew-only notes"
            />
          </div>
        </div>

        {deleted && (
          <div
            role="alert"
            className="border-destructive/40 bg-destructive/5 mt-2 space-y-2 border-t pt-2 text-xs"
          >
            <p className="text-destructive">
              Another Administrator deleted this detour while you were editing
              it. Your composition is still here.
            </p>
            <div className="flex gap-2">
              <Button type="button" size="sm" onClick={() => keepDetourAsNew()}>
                Save as new detour
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => closeDetourEditor()}
              >
                Discard
              </Button>
            </div>
          </div>
        )}

        {lastError !== null && (
          <p
            role="alert"
            className="text-destructive mt-2 border-t pt-2 text-xs"
          >
            {lastError}
          </p>
        )}

        <DetailSection>
          <DetailRow label="From">
            {flankLabels?.before ?? "The route"}
          </DetailRow>
          <DetailRow label="To">{flankLabels?.after ?? "The route"}</DetailRow>
          {view.additionalDistanceMeters !== null && (
            <DetailRow label="Extra distance">
              {formatDistance(
                view.additionalDistanceMeters,
                view.additionalDistanceMeters < 1000 ? "m" : "km",
              )}
            </DetailRow>
          )}
          {baselineRow?.created_by && (
            <DetailRow label="Created by">
              {formatAttributionName(baselineRow.created_by)}
            </DetailRow>
          )}
          {baselineRow?.updated_by && (
            <DetailRow label="Last written by">
              {formatAttributionName(baselineRow.updated_by)}
            </DetailRow>
          )}
        </DetailSection>
      </fieldset>

      <p className="text-muted-foreground mt-3 text-right text-[11px]">
        Save changes in the toolbar.
      </p>

      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="Discard detour draft?"
        description="This removes the saved draft for this direction. The composition cannot be recovered."
        confirmLabel="Discard"
        destructive
        onConfirm={() => {
          if (userId && directionId) {
            clearDetourSessionDraft(userId, directionId, editId);
          }
          markDetourDraftHandled();
          setDiscardOpen(false);
        }}
      />
    </section>
  );
}

const EMPTY_STOPS: NonNullable<
  ReturnType<typeof openSession>
>["working"]["stops"] = [];
