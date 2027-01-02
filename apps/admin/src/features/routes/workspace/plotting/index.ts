/**
 * The plotting view over the editing session (ADR-0039, T119): the shapes the
 * admin UI speaks, the facade store and the session routing helpers. The
 * session (`editing/`) is the source of truth; nothing here owns document
 * state of its own.
 */
export * from "./types";
export * from "./store";
export * from "./routing";
