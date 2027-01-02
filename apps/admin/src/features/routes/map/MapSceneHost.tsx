import { memo, useEffect, useMemo, useRef } from "react";
import { useMap } from "react-map-gl/maplibre";
import type { MapLayerMouseEvent } from "react-map-gl/maplibre";
import type { GeoLineString } from "@komyuter/shared";
import type { DetourBaseSplit } from "@/features/detours/detourSplit";
import { useDetourPreviewStore } from "@/features/detours/detourPreview";
import {
  isDetourEditing,
  isRestrictionEditing,
  useDetourEditor,
  useDetourUiStore,
  useRestrictionEditor,
} from "@/features/routes/workspace/editing";
import {
  useDetoursQuery,
  useDirectionsQuery,
  useRestrictionsQuery,
} from "@/features/routes/useRouteQueries";
import { DEFAULT_ROUTE_COLOR } from "@/features/routes/routeColors";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
import {
  buildRouteScene,
  MapRenderController,
} from "@/features/routes/workspace/editing";

interface MapSceneHostProps {
  readonly draft: GeoLineString | null;
  readonly connecting: GeoLineString | null;
  readonly color: string;
  readonly detourSplit: DetourBaseSplit | null;
}

/**
 * Hosts the map render controller for the workspace (Phase 1 of the editing
 * core migration, ADR-0039): it reads the same store/query fields the old
 * layer components read, builds the scene through the temporary adapter and
 * hands it to one controller per map. It draws nothing itself — the
 * controller owns the declared layer stack and the scene sources.
 */
export const MapSceneHost = memo(function MapSceneHost({
  draft,
  connecting,
  color,
  detourSplit,
}: MapSceneHostProps) {
  const map = useMap().current?.getMap();

  const routeId = usePlottingStore((s) => s.routeId);
  const directionId = usePlottingStore((s) => s.directionId);
  const routeColor = usePlottingStore((s) => s.routeMeta?.color ?? null);
  const detoursVisible = usePlottingStore((s) => s.layers.detours);

  const detour = useDetourEditor();
  const hiddenDetourIds = useDetourUiStore((s) => s.hiddenDetourIds);
  const detourOpen = detour !== null;
  const detourTargeted = detour !== null;
  const detourLoop = useMemo(
    () =>
      detour?.loop
        ? {
            type: "LineString" as const,
            coordinates: [...detour.loop.coordinates],
          }
        : null,
    [detour],
  );
  const editDetourId = detour?.editDetourId?.value ?? null;

  const restrictionEditorState = useRestrictionEditor();
  const selectedId = restrictionEditorState.selectedId;
  const fromIndex = restrictionEditorState.fromIndex;
  const toIndex = restrictionEditorState.toIndex;
  const restrictionKind = restrictionEditorState.kind;
  const restrictionDetourId = restrictionEditorState.detourId;
  const scopeDetourId = detourOpen
    ? (editDetourId ?? restrictionDetourId)
    : null;

  const { data: directions } = useDirectionsQuery(routeId);
  const { data: restrictions } = useRestrictionsQuery(directionId);
  const { data: detours } = useDetoursQuery(directionId);
  const direction =
    directions?.find((entry) => entry.direction_id === directionId) ?? null;

  const scene = useMemo(
    () =>
      buildRouteScene({
        routeId,
        color,
        draft,
        connecting,
        detourSplit,
        detourOpen,
        detourLoop,
        detourTargeted,
        detourColor: routeColor ?? DEFAULT_ROUTE_COLOR,
        detours: detours ?? [],
        detoursVisible,
        hiddenDetourIds,
        savedDetourColor: routeColor ?? DEFAULT_ROUTE_COLOR,
        direction,
        restrictions: restrictions ?? [],
        scopeDetourId,
        selectedId,
        fromIndex,
        toIndex,
        restrictionKind,
      }),
    [
      routeId,
      color,
      draft,
      connecting,
      detourSplit,
      detourOpen,
      detourLoop,
      detourTargeted,
      routeColor,
      detours,
      detoursVisible,
      hiddenDetourIds,
      direction,
      restrictions,
      scopeDetourId,
      selectedId,
      fromIndex,
      toIndex,
      restrictionKind,
    ],
  );

  const controllerRef = useRef<MapRenderController | null>(null);
  useEffect(() => {
    if (!map) return;
    const controller = new MapRenderController(map);
    controllerRef.current = controller;
    return () => {
      controller.dispose();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [map]);

  useEffect(() => {
    controllerRef.current?.setScene(scene);
  }, [map, scene]);

  // Clicking an unfocused alternative's line previews it; the popup owns the
  // CTA that focuses the editor. (Moved from DetourLayer with the layer.)
  useEffect(() => {
    if (!map) return;
    const onClick = (event: MapLayerMouseEvent) => {
      if (isDetourEditing()) return;
      if (isRestrictionEditing()) return;
      const detourId = event.features?.[0]?.properties?.detourId;
      const detour = (detours ?? []).find(
        (candidate) => candidate.detour_id === detourId,
      );
      if (detour) {
        useDetourPreviewStore
          .getState()
          .show(detour, [event.lngLat.lng, event.lngLat.lat]);
      }
    };
    map.on("click", "detour-line", onClick);
    return () => {
      map.off("click", "detour-line", onClick);
    };
  }, [map, detours]);

  return null;
});
