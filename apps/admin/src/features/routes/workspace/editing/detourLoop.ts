import type { CoordinatePair, GeoLineString } from "@komyuter/shared";
import { snapPreview } from "@/features/routes/routesApi";
import {
  addSessionEffectRunner,
  dispatchSession,
  sessionState,
} from "./sessionStore";
import { sessionEpoch } from "./session/effects";
import type { SessionEffect } from "./session/types";

/**
 * Runs the detour loop rebuild requested by the reducer (ADR-0039 §5).
 *
 * The reducer never awaits: it emits `buildDetourLoop` with the anchors and
 * stop coordinates and records the loop keys on the draft. The runner snaps
 * the loop (Mapbox preview through `snapPreview`, or a straight line when the
 * service fails, flagged `upstream_error`) and dispatches `DetourLoopBuilt`
 * stamped with the epoch the request was made under. The reducer drops a
 * result whose epoch or keys no longer match, so a late answer can never
 * overwrite a newer composition.
 */
export type LoopSnapper = (
  coordinates: CoordinatePair[],
) => Promise<GeoLineString>;

const defaultSnapper: LoopSnapper = async (coordinates) =>
  (await snapPreview(coordinates)).polyline;

let snapper: LoopSnapper = defaultSnapper;

/** Test seam: pass `null` to restore the Mapbox snapper. */
export function setLoopSnapper(next: LoopSnapper | null): void {
  snapper = next ?? defaultSnapper;
}

const pending = new Set<Promise<void>>();

/** Resolves when every loop request started so far has been dispatched. */
export function whenDetourLoopsSettled(): Promise<void> {
  return Promise.allSettled([...pending]).then(() => undefined);
}

type BuildLoopEffect = Extract<SessionEffect, { type: "buildDetourLoop" }>;

export function runBuildDetourLoop(
  effect: BuildLoopEffect,
  epoch: number = sessionEpoch(sessionState()),
): Promise<void> {
  const coordinates = [...effect.coordinates] as CoordinatePair[];
  const task = (async () => {
    let loop: GeoLineString;
    let warning: "upstream_error" | null = null;
    try {
      loop = await snapper(coordinates);
    } catch {
      loop = { type: "LineString", coordinates };
      warning = "upstream_error";
    }
    dispatchSession({
      type: "DetourLoopBuilt",
      epoch,
      detourId: effect.detourId,
      entryKey: effect.entryKey,
      exitKey: effect.exitKey,
      stopsKey: effect.stopsKey,
      loop: { coordinates: loop.coordinates },
      warning,
    });
  })();
  pending.add(task);
  void task.finally(() => {
    pending.delete(task);
  });
  return task;
}

// The session store hands every reducer effect to this runner, so undo, redo,
// cancel and every command rebuild a pending loop through the same path.
addSessionEffectRunner((effect, epoch) => {
  if (effect.type === "buildDetourLoop") void runBuildDetourLoop(effect, epoch);
});
