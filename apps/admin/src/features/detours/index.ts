/**
 * Detour (alternative-route) feature surface for the admin workspace.
 *
 * Modules: the planning store (detourStore), the right-panel editing surface
 * (DetourGroup — tool-driven, same workflow as the base route), the nested
 * list (DetourList), and the notable-stop picker. The map rendering lives in
 * the workspace's `MapSceneHost` (the editing core's render controller draws
 * the detour draft source). Feature code imports from this barrel only.
 */
export * from "./detourStore";
export * from "./DetourGroup";
export * from "./DetourStopGroup";
export * from "./target";
