/**
 * The wire protocol — the single source of truth for every shape that crosses
 * the server/client boundary. Documented in WIRE.md; produced by
 * `server/recompute.ts` and the API-route envelope; consumed by the client
 * runtime and island dispatch via `wire/apply.ts`.
 *
 * This module is types-only (no DOM, no server imports) so both sides can
 * import it. Keep it that way: a new patch op or directive is added HERE and
 * nowhere else — producers and appliers then fail to typecheck until they
 * handle it.
 */

import type { Refusal } from '../engine/types.ts'

/** Slot positions (data-slot) vs element identities (data-stator-id) — the
 *  two addressing dimensions, orthogonal to the op. */
export type SlotTarget = { kind: 'slot'; id: string }
export type ElementTarget = { kind: 'element'; id: string }
export type PatchTarget = SlotTarget | ElementTarget

/**
 * Wire patch. Addressing is a discriminated `target` and the op describes
 * what to do at that target.
 *
 * The keyed-list ops (`insert`/`remove`/`move`) address element children of a
 * list slot **by index, sequentially**: each op's indices refer to the DOM
 * state after every preceding op in the batch has been applied. The server
 * emits them from a replay simulation, so a batch is deterministic.
 *
 * An index is only right while the page shows the rows the server diffed from,
 * so each op also names a row by its key token (the row root's
 * `data-stator-key`): `remove` and `move` name the row they act on, and
 * `insert` names the row it lands in front of (`null` to append). A client
 * that finds a different row there has diverged from the server, and reloads
 * instead of applying the batch.
 *
 * Reserved future ops (not yet emitted, documented for the wire spec):
 *   - 'attr-add' / 'attr-remove' on element targets (per-class toggles)
 *   - 'prop' on element targets (IDL property writes that have no attr)
 */
export type Patch =
  | { target: SlotTarget; op: 'text'; value: string }
  | { target: SlotTarget; op: 'html'; value: string }
  /** `value: null` removes the attribute — boolean attributes (disabled,
   *  checked, open, …) toggle by presence, so the wire must express absence. */
  | { target: ElementTarget; op: 'attr'; name: string; value: string | null }
  | { target: SlotTarget; op: 'insert'; index: number; before: string | null; value: string }
  | { target: SlotTarget; op: 'remove'; index: number; key: string }
  | { target: SlotTarget; op: 'move'; from: number; to: number; key: string }

/** A client directive describing a side effect the client should perform
 *  after applying patches. See the response-directives spec for the full list. */
export type Directive =
  | { type: 'navigate'; to: string }
  /** `reason` marks a reload the server sends as a remedy for a mismatch, with
   *  the value it expected; the page runtime guards those against repeating.
   *  A plain reload carries neither. */
  | { type: 'reload'; reason?: 'build' | 'layout'; build?: string; layout?: string }
  | { type: 'push-url'; to: string }
  | { type: 'replace-url'; to: string }
  | { type: 'focus'; target: { kind: 'slot' | 'element'; id: string } }
  | {
      type: 'scroll'
      target: { kind: 'slot' | 'element'; id: string }
      behavior?: 'smooth' | 'auto'
    }
  | { type: 'event'; name: string; detail?: unknown }

/** The JSON envelope carried by `/__events` responses, API-route responses,
 *  and SSE messages. */
export interface WireEnvelope {
  patches?: Patch[]
  directives?: Directive[]
  /** POST /__events only: whether the event committed a transition (any
   *  machine touched). Distinguishes a guard-dropped event (HTTP 200, zero
   *  patches, committed: false) from a committed one that happened to patch
   *  nothing on this page. */
  committed?: boolean
  /** POST /__events only: the committed event started an effect, so what it
   *  asked for is still being done and its outcome arrives later. A form
   *  that sent it is not reset. */
  started?: boolean
  /** Why the request was refused: from `/__events` with `committed: false`,
   *  when the target machine's guard said (`helpers.refuse`) or the event
   *  failed its schema, and from a command route whose body failed its schema
   *  or whose handler returned one. A response that carries it is a 422; a
   *  200 never does. Never sent on SSE frames. */
  refusal?: Refusal
  /** The live connection this message is ordered on. Present on a live
   *  connection's patch messages and its opening message, and on the
   *  `/__events` answer that delivers the dispatching page's own patches in
   *  place of that connection. Absent everywhere else. */
  stream?: string
  /** This message's place on `stream`, counted from 0 at the connection's
   *  opening message. A page applies a stream's messages in this order,
   *  whichever channel each arrived on. Always sent with `stream`. */
  seq?: number
}
