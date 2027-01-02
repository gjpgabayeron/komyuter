import { useEffect } from "react";
import { useMap } from "react-map-gl/maplibre";
import { usePlottingStore } from "@/features/routes/workspace/plotting";

/**
 * Applies the 3D camera when the basemap style is "3d" (the liberty style
 * shown in a tilted perspective, per OpenFreeMap's own demo): tilts the map
 * to pitch 60 and allows rotation; switching back to a flat style levels the
 * camera. Mirrors OpenFreeMap's liberty-3d demo behavior.
 *
 * P4: a style swap finishes loading after the effect runs, and the old code
 * returned on `!isStyleLoaded()` without ever retrying, so the tilt (or the
 * levelling) could be lost for the life of the page. The effect now waits for
 * the next style/load event and applies once.
 */
export function PerspectiveController() {
  const map = useMap().current?.getMap();
  const baseStyle = usePlottingStore((s) => s.layers.baseStyle);

  useEffect(() => {
    if (!map) return;
    let applied = false;
    const apply = () => {
      if (applied || !map.isStyleLoaded()) return;
      applied = true;
      map.easeTo({
        pitch: baseStyle === "3d" ? 60 : 0,
        bearing: 0,
        duration: 500,
      });
      map.off("styledata", apply);
      map.off("load", apply);
    };
    apply();
    map.on("styledata", apply);
    map.on("load", apply);
    return () => {
      applied = true;
      map.off("styledata", apply);
      map.off("load", apply);
    };
  }, [map, baseStyle]);

  return null;
}
