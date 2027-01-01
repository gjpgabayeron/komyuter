import { create } from "zustand";
import type { DetourEntity } from "@/features/routes/routesApi";

export interface DetourPreview {
  detour: DetourEntity;
  longitude: number;
  latitude: number;
}

interface DetourPreviewState {
  preview: DetourPreview | null;
  show: (detour: DetourEntity, at: readonly [number, number]) => void;
  hide: () => void;
}

/**
 * L-26: a preview belongs to the Direction the alternative was saved on. Once
 * another Direction is open the popup's CTA would rebuild the wrong target, so
 * the preview is treated as gone rather than left with a dead button.
 */
export function previewOwnedBy(
  preview: DetourPreview | null,
  directionId: string | null,
): boolean {
  return preview !== null && preview.detour.direction_id === directionId;
}

/**
 * A read-only preview of a saved alternative, opened by clicking its line or
 * stop marker while the main route is focused. It deliberately does NOT open
 * the editor: the popup carries the CTA that does that. View state only — it
 * never touches the editing session.
 */
export const useDetourPreviewStore = create<DetourPreviewState>((set) => ({
  preview: null,
  show: (detour, at) =>
    set({
      preview: { detour, longitude: at[0], latitude: at[1] },
    }),
  hide: () => set({ preview: null }),
}));

export function showDetourPreview(
  detour: DetourEntity,
  at: readonly [number, number],
): void {
  useDetourPreviewStore.getState().show(detour, at);
}

export function hideDetourPreview(): void {
  useDetourPreviewStore.getState().hide();
}
