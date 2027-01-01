/**
 * Detour (alternative-route) feature surface for the admin workspace.
 *
 * Modules: the session-backed draft persistence (detourDraft), the right-panel
 * editing surface (DetourGroup — tool-driven, same workflow as the base route),
 * the nested stop editor (DetourStopGroup), the save hook and the read-only
 * preview of a saved alternative. The map rendering lives in the workspace's
 * `MapSceneHost` (the editing core's render controller draws the detour
 * sources). Feature code imports from this barrel only.
 */
export * from "./detourDraft";
export * from "./detourPreview";
export * from "./useDetourDraftPersistence";
export * from "./DetourGroup";
export * from "./DetourStopGroup";
export * from "./useDetourSave";
