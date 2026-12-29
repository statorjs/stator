import type {
  AnyMachineDef,
  EventInputOf,
  EventObject,
  Refusal,
  RefusalOf,
  Sender,
  SendResult,
} from '../engine/index.ts'
import { withDispatchContext } from './dispatch-context.ts'
import type { MachineStore } from './machine-store.ts'
import { SessionRuntime } from './session-runtime.ts'
import { fanOut } from './sse.ts'
import { validateEvent } from './validate-event.ts'

/**
 * Server-originated dispatch to an APP-lifecycle machine — the entry point
 * for webhooks and cron jobs. No HTTP request, no
 * session, no lock (app actors are long-lived and in-process; sends are
 * atomic): send → persist opted-in touched shared machines → fan out to every
 * live SSE connection whose route reads a touched machine.
 *
 * Typed like client dispatch: the machine is addressed by its imported def
 * and the event checks against what its schema accepts. Answers
 * `{ committed }`, plus `refusal` when the machine's guard refused with a
 * reason; its `code` is typed by the machine's `refusals:` vocabulary.
 *
 * A webhook body is outside data, so an event the machine declared a schema
 * for is validated here: a payload that fails answers
 * `{ committed: false, refusal }` with `code: 'invalid'` and the machine is
 * not sent it. The machine receives the schema's output.
 */
export async function dispatchToApp<D extends AnyMachineDef>(
  store: MachineStore,
  machine: D,
  event: EventInputOf<D>,
  opts?: SendAs,
): Promise<SendResult<RefusalOf<D>>> {
  appHandle(store, machine.name)
  const checked = await validateEvent(machine, event as { type: string })
  if (checked.refusal) {
    return { committed: false, refusal: checked.refusal } as SendResult<RefusalOf<D>>
  }
  return sendToApp(store, machine, checked.event, senderOf(opts, { system: true }))
}

/** Passed as `{ as: system }` to a route's `dispatch`: the event is the
 *  system's own, whoever's request it is sent in. */
export const system: unique symbol = Symbol('stator.system')

/** Who a send is from, as its caller may say. */
export interface SendAs {
  /** `system` for the app's own authority, or the claims of the person
   *  the event is sent for (`undefined` for a visitor with none). */
  as?: unknown
}

/** `{ as: system }` is the system, `{ as: claims }` is that person, and with
 *  neither it is `fallback`. */
export function senderOf(opts: SendAs | undefined, fallback: Sender): Sender {
  if (!opts || !('as' in opts)) return fallback
  return opts.as === system ? { system: true } : { system: false, claims: opts.as }
}

function appHandle(store: MachineStore, name: string) {
  const handle = store.appInstance(name)
  if (handle) return handle
  const known = store.hasMachine(name)
  throw new Error(
    known
      ? `stator: dispatchToApp("${name}") — machine is not shared-lifecycle. ` +
          `Session machines are dispatched per-session via /__events or an API route.`
      : `stator: dispatchToApp("${name}") — unknown machine. Is it in the machines directory?`,
  )
}

/**
 * `dispatchToApp` without the validation: for an event the engine raised (an
 * app effect's completion, an `after` timer's send). Such an event is already
 * a schema's output, and a schema that transforms would fail on it.
 */
export async function sendToApp<D extends AnyMachineDef>(
  store: MachineStore,
  machine: D,
  event: EventObject,
  sender: Sender = { system: true },
): Promise<SendResult<RefusalOf<D>>> {
  const name = machine.name
  const handle = appHandle(store, name)

  const touched = new Set<string>([name])
  // A throwaway runtime backs `reads` resolution for the dispatch context:
  // shared machines resolve via its app-instance fallback, and a stray read of a
  // session machine throws (correct — there is no session here).
  const runtime = new SessionRuntime(`@app-dispatch:${name}`, store)
  try {
    const before = handle.actor.getCommitCount()
    let refusal: Refusal | undefined
    withDispatchContext({ runtime, touched }, () => {
      refusal = handle.actor.send(event as never, sender)?.refusal
    })
    if (handle.actor.getCommitCount() === before) touched.delete(name)
    for (const touchedName of touched) {
      await store.persistAppMachine(touchedName)
    }
    await fanOut(touched)
    // Same contract as client and API-route dispatch: did the TARGET machine
    // actually commit a transition? Webhook receivers use this to tell a
    // processed event from a guard-dropped duplicate.
    // A webhook can also answer a duplicate by the guard's code.
    const committed = touched.has(name)
    // The vocabulary that narrows the code is type-level only (`refusals:`).
    return (!committed && refusal ? { committed, refusal } : { committed }) as SendResult<
      RefusalOf<D>
    >
  } finally {
    runtime.dispose()
  }
}
