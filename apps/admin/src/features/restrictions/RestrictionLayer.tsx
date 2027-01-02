import { memo, useEffect } from "react";
import { Flag, Play } from "lucide-react";
import { Marker, useMap } from "react-map-gl/maplibre";
import type { MapLayerMouseEvent } from "maplibre-gl";
import type { GeoLineString, RestrictionKind } from "@komyuter/shared";

import { usePlottingStore } from "@/features/routes/workspace/plotting";
import {
  useDetoursQuery,
  useDirectionsQuery,
  useRestrictionsQuery,
} from "@/features/routes/useRouteQueries";
import { useDetourEditor } from "@/features/routes/workspace/editing";
import {
  RESTRICTION_KIND_TEXT,
  restrictionColorFor,
} from "@/features/routes/map/constants";
import { nearestVertexIndex } from "./restrictionHelpers";
import { inheritedMainRestrictions } from "./inheritance";
import {
  isRestrictionEditing,
  moveRestrictionEndpoint,
  requestSelectRestriction,
  restrictionEditor,
  useRestrictionEditor,
} from "@/features/routes/workspace/editing";

interface EndpointMarker {
  key: string;
  label: string;
  role: "start" | "end";
  restrictionId?: string;
  coordinate: [number, number];
  color: string;
  textColor: string;
  selected: boolean;
  line: GeoLineString;
  editable: boolean;
}

const RESTRICTION_LAYER_IDS = [
  "restriction-line",
  "restriction-band",
  "restriction-band-selected",
];

/**
 * Draws the restriction ENDPOINT MARKERS and the restriction-line click
 * target over the saved Direction polyline. Restrictions are index ranges of
 * the SAVED base line, not the live draft: a draft edit can re-snap the path,
 * and the indices the server validates against are the ones already stored.
 *
 * The restriction band/draft lines themselves are drawn by the workspace's
 * `MapSceneHost` (the editing core's render controller owns the layer stack).
 */
export const RestrictionLayer = memo(function RestrictionLayer() {
  const map = useMap().current?.getMap();

  const routeId = usePlottingStore((s) => s.routeId);
  const directionId = usePlottingStore((s) => s.directionId);
  const editor = useRestrictionEditor();
  const selectedId = editor.selectedId;
  const fromIndex = editor.fromIndex;
  const toIndex = editor.toIndex;
  const kind = editor.kind;
  const mode = editor.mode;
  const editing = editor.editing;
  const detourId = editor.detourId;
  const detourView = useDetourEditor();
  const detourOpen = detourView !== null;
  const editDetourId = detourView?.editDetourId?.value ?? null;
  const scopeDetourId = detourOpen ? (editDetourId ?? detourId) : null;

  const { data: directions } = useDirectionsQuery(routeId);
  const { data: restrictions } = useRestrictionsQuery(directionId);
  const { data: detours } = useDetoursQuery(directionId);
  const direction =
    directions?.find((d) => d.direction_id === directionId) ?? null;
  const detour =
    detours?.find((item) => item.detour_id === scopeDetourId) ?? null;
  const scopedRestrictions = (restrictions ?? []).filter(
    (restriction) => restriction.detour_id === scopeDetourId,
  );
  const inherited =
    detour && direction
      ? inheritedMainRestrictions(
          direction.base_polyline,
          detour,
          restrictions ?? [],
        )
      : [];
  const visibleRestrictions = [...scopedRestrictions, ...inherited];
  const lineFor = (restriction: { detour_id: string | null }) =>
    restriction.detour_id === null
      ? direction?.base_polyline
      : detour?.detour_polyline;
  const draftLine =
    scopeDetourId !== null ? detour?.detour_polyline : direction?.base_polyline;
  const selectedRestriction =
    visibleRestrictions.find(
      (restriction) => restriction.restriction_id === selectedId,
    ) ?? null;

  useEffect(() => {
    if (!map) return;
    const onClick = (event: MapLayerMouseEvent) => {
      if (!isRestrictionEditing()) return;
      if (usePlottingStore.getState().tool !== "select") return;
      const restrictionId = event.features?.[0]?.properties?.restrictionId;
      const restriction = scopedRestrictions.find(
        (candidate) => candidate.restriction_id === restrictionId,
      );
      if (restriction) requestSelectRestriction(restriction);
    };
    map.on("click", RESTRICTION_LAYER_IDS, onClick);
    return () => {
      map.off("click", RESTRICTION_LAYER_IDS, onClick);
    };
  }, [map, scopedRestrictions]);

  const selectedRangeChanged =
    selectedRestriction !== null &&
    (fromIndex !== selectedRestriction.from_coord_index ||
      toIndex !== selectedRestriction.to_coord_index);
  const draftRangeActive =
    mode === "picking" || selectedId === null || selectedRangeChanged;

  const endpointMarkers: EndpointMarker[] = [];
  const addEndpoint = (
    restrictionId: string | undefined,
    role: "start" | "end",
    index: number,
    markerKind: RestrictionKind,
    selected: boolean,
    line: GeoLineString,
    editable: boolean,
  ) => {
    const coordinate = line.coordinates[index];
    if (!coordinate) return;
    endpointMarkers.push({
      key: `${restrictionId ?? "draft"}-${role}`,
      label: role === "start" ? "Start" : "End",
      role,
      restrictionId,
      coordinate,
      color: restrictionColorFor(markerKind),
      textColor: RESTRICTION_KIND_TEXT[markerKind],
      selected,
      line,
      editable,
    });
  };

  for (const restriction of visibleRestrictions) {
    if (!restriction.is_active && restriction.restriction_id !== selectedId) {
      continue;
    }
    if (restriction.restriction_id === selectedId && draftRangeActive) {
      continue;
    }
    const line = lineFor(restriction);
    if (!line) continue;
    const selected = restriction.restriction_id === selectedId;
    const editable = restriction.detour_id === scopeDetourId;
    addEndpoint(
      restriction.restriction_id,
      "start",
      restriction.from_coord_index,
      restriction.kind,
      selected,
      line,
      editable,
    );
    addEndpoint(
      restriction.restriction_id,
      "end",
      restriction.to_coord_index,
      restriction.kind,
      selected,
      line,
      editable,
    );
  }

  if (draftRangeActive && draftLine) {
    const draftId = selectedId ?? undefined;
    if (fromIndex !== null) {
      addEndpoint(draftId, "start", fromIndex, kind, true, draftLine, true);
    }
    if (toIndex !== null) {
      addEndpoint(draftId, "end", toIndex, kind, true, draftLine, true);
    }
  }

  const moveMarker = (
    marker: EndpointMarker,
    lngLat: { lng: number; lat: number },
  ) => {
    if (!marker.editable) return;
    const index = nearestVertexIndex([lngLat.lng, lngLat.lat], marker.line);
    if (index === null) return;
    if (
      marker.restrictionId &&
      restrictionEditor().selectedId !== marker.restrictionId
    ) {
      const restriction = scopedRestrictions.find(
        (candidate) => candidate.restriction_id === marker.restrictionId,
      );
      if (restriction) requestSelectRestriction(restriction);
    }
    moveRestrictionEndpoint(marker.role === "start" ? "from" : "to", index);
  };

  return (
    <>
      {endpointMarkers.map((marker) => (
        <Marker
          key={marker.key}
          longitude={marker.coordinate[0]}
          latitude={marker.coordinate[1]}
          anchor="bottom"
          draggable={editing && marker.editable}
          onDragEnd={(event: { lngLat: { lng: number; lat: number } }) =>
            moveMarker(marker, event.lngLat)
          }
        >
          <span
            title={marker.label}
            className={[
              "flex items-center gap-1 border-2 border-white px-1.5 py-0.5 text-[10px] leading-none font-semibold",
              marker.role === "start" ? "rounded-full" : "rounded-[3px]",
              marker.selected
                ? "ring-foreground scale-110 ring-2"
                : "opacity-80",
              editing && marker.editable
                ? "cursor-grab active:cursor-grabbing"
                : "pointer-events-none",
            ].join(" ")}
            style={{
              backgroundColor: marker.color,
              color: marker.textColor,
            }}
          >
            {marker.role === "start" ? (
              <Play className="size-2.5 fill-current" />
            ) : (
              <Flag className="size-2.5" />
            )}
            {marker.selected ? marker.label : null}
          </span>
        </Marker>
      ))}
    </>
  );
});
