import type {
  AnyMachineDef,
  EventInputOf,
  EventObject,
  Refusal,
  RefusalOf,
  Sender,
  SendResult,
} from '../engine/index.ts'
import { instanceId, isMachineAt, keyOf, type NamedMachine } from '../engine/index.ts'
import { askedFrom, type Origin, withDispatchContext } from './dispatch-context.ts'
import { settleFlows } from './flows.ts'
import { idForProxy } from './instance-proxy.ts'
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
export async function dispatchShared<D extends AnyMachineDef>(
  store: MachineStore,
  target: NamedMachine<D>,
  event: EventInputOf<D>,
  opts?: SendAs,
): Promise<SendResult<RefusalOf<D>>> {
  const machine = (isMachineAt(target) ? target.def : target) as D
  let id = machine.name
  if (isMachineAt(target)) {
    // `Machine.at(key)`: the instance is started here if nothing holds it. A
    // key that does not fit the machine's schema is refused as a payload is.
    const reached = await store.reachLoaded(machine, target.key)
    if ('refused' in reached || 'missing' in reached) {
      const why = 'missing' in reached ? 'names no instance' : reached.refused
      return {
        committed: false,
        refusal: { code: 'invalid', source: 'schema', message: `key: ${why}` },
      } as SendResult<RefusalOf<D>>
    }
    id = instanceId(machine.name, keyOfHandle(reached))
  } else {
    appHandle(store, machine)
  }
  const checked = await validateEvent(machine, event as { type: string })
  if (checked.refusal) {
    return { committed: false, refusal: checked.refusal } as SendResult<RefusalOf<D>>
  }
  return sendToShared(store, machine, checked.event, senderOf(opts, { system: true }), id)
}

const keyOfHandle = (handle: { proxy: object }) => keyOf(idForProxy(handle.proxy) ?? '')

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

function appHandle(store: MachineStore, machine: AnyMachineDef, id: string = machine.name) {
  const name = machine.name
  const handle = store.sharedInstance(id)
  if (handle) return handle
  if (machine.key && id === name) {
    throw new Error(
      `stator: dispatch("${name}") — the machine has a key, so an event goes to one of its ` +
        'instances: dispatch(Machine.at(key), event).',
    )
  }
  const known = store.hasMachine(name)
  throw new Error(
    known
      ? `stator: dispatch("${name}") — machine is not shared-lifecycle. ` +
          `Session machines are dispatched per-session via /__events or an API route.`
      : `stator: dispatch("${name}") — unknown machine. Is it in the machines directory?`,
  )
}

/**
 * `dispatch` without the validation: for an event the engine raised (an
 * app effect's completion, an `after` timer's send). Such an event is already
 * a schema's output, and a schema that transforms would fail on it.
 */
export async function sendToShared<D extends AnyMachineDef>(
  store: MachineStore,
  machine: D,
  event: EventObject,
  sender: Sender = { system: true },
  /** The instance the event is for: the machine's one, or the id of one
   *  instance of a machine with a key. */
  id: string = machine.name,
  /** The page the event came from, when there is one to answer. */
  origin?: Origin,
  /** False for the instance's own work: a timer of its own firing, or one
   *  of its effects finishing. That is not somebody needing the instance,
   *  so it does not keep an instance with a key in memory. A machine that
   *  polls on a timer would otherwise never be let go. */
  reached = true,
): Promise<SendResult<RefusalOf<D>>> {
  const name = id
  const handle = appHandle(store, machine, id)
  if (reached) store.keep(id)

  const touched = new Set<string>([name])
  // A throwaway runtime backs `reads` resolution for the dispatch context:
  // shared machines resolve via its app-instance fallback, and a stray read of a
  // session machine throws (correct — there is no session here).
  const runtime = new SessionRuntime(`@shared-dispatch:${name}`, store)
  try {
    const before = handle.actor.getCommitCount()
    let refusal: Refusal | undefined
    const { navigate } = askedFrom(origin, () =>
      withDispatchContext({ runtime, touched, flowJobs: runtime.flowJobs }, () => {
        refusal = handle.actor.send(event as never, sender)?.refusal
      }),
    )
    if (handle.actor.getCommitCount() === before) touched.delete(name)
    const committed = touched.has(name)
    // What the event announced is acted on before anything is saved, so a
    // flow's sends are saved and told to pages with the rest. A session is
    // behind the event only when it came from a page.
    await settleFlows(store, {
      jobs: runtime.flowJobs,
      touched,
      runtime,
      ...(origin ? { session: { id: origin.sessionId, held: false }, origin } : {}),
    })
    for (const touchedName of touched) {
      await store.persistSharedMachine(touchedName)
    }
    await fanOut(touched)
    // Same contract as client and API-route dispatch: did the TARGET machine
    // actually commit a transition? Webhook receivers use this to tell a
    // processed event from a guard-dropped duplicate.
    // A webhook can also answer a duplicate by the guard's code.
    // The vocabulary that narrows the code is type-level only (`refusals:`).
    return (
      !committed && refusal
        ? { committed, refusal }
        : navigate !== undefined
          ? { committed, navigate }
          : { committed }
    ) as SendResult<RefusalOf<D>>
  } finally {
    runtime.dispose()
  }
}

/**
 * `dispatchToApp` as 3.x spelled it, for the app object and `boot`'s context.
 * It is not in their types: it is there so that code which still calls it is
 * told what to write.
 */
export const removedDispatchToApp = {
  dispatchToApp(): never {
    throw new Error(
      'stator: dispatchToApp was renamed in 4.0. Write dispatch(Machine, event): ' +
        "app.dispatch on the app object, and dispatch in boot's context.",
    )
  },
}
