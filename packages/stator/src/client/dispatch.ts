import type {
  AnyMachineDef,
  BrowserEventOf,
  MachineAt,
  NamedMachine,
  Refusal,
  RefusalOf,
} from '../engine/index.ts'
import { applyDirectives, applyPatches } from '../wire/apply.ts'
import { inOrder } from '../wire/order.ts'
import { newEventId } from './client-id.ts'
import { answerOf, type DispatchError, emitDispatchRefused, postEvent } from './transport.ts'

/** What `dispatch()` resolves with. A union on `ok`, and on `committed` within
 *  a success: after `if (!result.ok)` the `error` is present and typed, a
 *  success never carries one, and a `refusal` exists only on an answer that
 *  did not commit. Every field reads (and destructures) without narrowing.
 *
 *  `Code` is the refusal vocabulary: `dispatch()` fills it with the target
 *  machine's `refusals:` (`RefusalOf<D>`), and it is `string` when the
 *  machine declares none. */
export type DispatchResult<Code extends string = string> =
  | {
      /** The server processed the event and answered with an envelope: a 200,
       *  or a 422 that carries a refusal. */
      ok: true
      /** The event committed a transition. */
      committed: true
      /** Patches applied to THIS page (a committed event may patch zero slots
       *  here if the touched machines aren't bound on the current route). */
      patchCount: number
      refusal?: undefined
      error?: undefined
    }
  | {
      ok: true
      /** The machine was asked and no transition fired: a guard refused, or
       *  the current state does not handle the event. The UI should not
       *  pretend something happened. */
      committed: false
      patchCount: number
      /** Why the machine refused: present when a guard gave a reason with
       *  `refuse()` (the server answered 422), absent for a bare refusal. */
      refusal?: Refusal<Code>
      error?: undefined
    }
  | {
      /** The event never reached a machine or the answer did not arrive: a
       *  network failure, a timeout, a non-2xx other than a refusal, or a
       *  malformed body. */
      ok: false
      committed: false
      patchCount: 0
      refusal?: undefined
      /** How the POST failed, with the server's `error` string as `message`
       *  when the body had one. */
      error: DispatchError
    }

/**
 * Commit an event to a SERVER machine over the existing `/__events` wire — the
 * one visible boundary crossing from a client island. Addressed by the imported
 * machine def (not a magic string), or by `Machine.at(key)` for one instance of
 * a machine with a key; the event is typed against that machine's event union. Applies the returned patches and reports what actually
 * happened: transport success, commit, and patch count are three different
 * facts, and buttons that say "done" should be looking at `committed`. An
 * answer that did not commit carries the machine's `refusal` when a guard gave
 * one, and fires `stator:dispatch-refused` on window.
 *
 * This is the client half of [[typed-events-and-machine-mediated-dispatch]].
 * The compiler resolves a server-machine identity import into a stub carrying
 * `{ name }`; this helper reads the name and posts.
 */
export async function dispatch<D extends AnyMachineDef>(
  machine: NamedMachine<D>,
  event: BrowserEventOf<D>,
): Promise<DispatchResult<RefusalOf<D>>> {
  // `Machine.at(key)` names one instance. The key goes as it was written and
  // the server reads it through the machine's schema, so the browser never
  // decides which instance a key means.
  const at = (machine as Partial<MachineAt<D>>).__statorMachineAt
    ? (machine as MachineAt<D>)
    : undefined
  const body = {
    machine: at ? at.def.name : (machine as D).name,
    ...(at ? { key: at.key } : {}),
    event: event as { type: string },
  }
  const result = await postEvent(
    { ...body, eventId: newEventId() },
    `GET ${location.pathname}${location.search}`,
  )
  if (!result.ok) {
    return { ok: false, committed: false, patchCount: 0, error: result.error }
  }
  const data = result.envelope
  const { committed, refusal } = answerOf(result)
  const patchCount = data.patches?.length ?? 0
  const answer: DispatchResult = committed
    ? { ok: true, committed, patchCount }
    : { ok: true, committed, patchCount, ...(refusal !== undefined ? { refusal } : {}) }
  // A 422 envelope (a refusal) is applied like a 200's: one code path, and
  // both lists are empty on a refusal. Each patch is contained by
  // `applyPatches`; the `try` keeps a directive that throws (a `push-url` the
  // browser refuses) from turning an answered event into a rejection, since
  // `dispatch()` resolves on every path.
  //
  // On a live page the answer has a place among the event stream's messages,
  // and it is applied there: after the ones before it, which may still be on
  // their way, and before any later one that arrived first.
  await inOrder(data, false, () => {
    try {
      applyPatches(data.patches ?? [])
      applyDirectives(data.directives ?? [])
    } catch (err) {
      console.error('stator: applying the dispatch response failed', err)
    }
  })
  // A refusal is an answer, not a failure: `stator:dispatch-refused`, never
  // `stator:dispatch-error`. Fired after the envelope is applied, as for a
  // template send.
  if (!committed) emitDispatchRefused(body, refusal)
  // The code arrives as a plain string; the machine's `refusals:` vocabulary
  // that narrows it is type-level only.
  return answer as DispatchResult<RefusalOf<D>>
}
