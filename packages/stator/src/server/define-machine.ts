/**
 * The framework's machine API now lives in `../engine` — Stator's own
 * isomorphic state-machine engine (replacing the XState-backed POC). This
 * module re-exports it so existing server-side imports keep resolving.
 */
export * from '../engine/index.ts'
