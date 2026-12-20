import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import * as v from 'valibot'
import { deleteCustomer, insertCustomer, updateCustomer, type WriteResult } from '../lib/customers.ts'
import { CustomerFields, CustomerId } from '../lib/schemas.ts'
import StaffMachine from './staff.ts'

/** What the last write came to, for the page that asked for it. */
export type Outcome =
  | { kind: 'none' }
  | { kind: 'saving' }
  | { kind: 'done'; did: Did; id: number; name: string }
  | { kind: 'problem'; field: 'email' | null; message: string }

type Did = 'created' | 'updated' | 'deleted'

type EditorContext = { outcome: Outcome }

const EditorEvents = events({
  CREATE: CustomerFields,
  UPDATE: v.object({ id: CustomerId, ...CustomerFields.entries }),
  DELETE: v.object({ id: CustomerId }),
  /** The page has shown the outcome and is done with it. */
  CLEAR: null,
  // What the write reports. Only this machine's own effects send these.
  WROTE: serverOnly<{ did: Did; id: number; name: string }>(),
  FAILED: serverOnly<{ field: 'email' | null; message: string }>(),
})
type EditorEvent = typeof EditorEvents

/** Every write starts the same way: the page shows it is in flight. */
const begin = (ctx: EditorContext) => {
  ctx.outcome = { kind: 'saving' }
}

const NOT_ALLOWED = 'Your account can view customers but not change them.'
const EMAIL_TAKEN = 'Another customer already has that email.'
const GONE = 'That customer no longer exists. Someone else may have deleted it.'
const UNREACHABLE = 'The database could not be reached, so nothing was saved. Try again.'
const TOO_SLOW =
  'The save is taking too long. It may still finish: check the customer list before you try again.'

/** The completion event for a write, whatever it came to. A throw from the
 *  driver is a failure the page shows, not a crash. */
async function report(did: Did, write: () => Promise<WriteResult>): Promise<EditorEvent> {
  try {
    const result = await write()
    if (result.ok) return { type: 'WROTE', did, id: result.id, name: result.name }
    return result.reason === 'email-taken'
      ? { type: 'FAILED', field: 'email', message: EMAIL_TAKEN }
      : { type: 'FAILED', field: null, message: GONE }
  } catch {
    return { type: 'FAILED', field: null, message: UNREACHABLE }
  }
}

/**
 * The one write this session has in flight. Every change to a customer goes
 * through here, and it happens in three steps:
 *
 *   1. A guard decides whether the change is allowed. It is synchronous, so
 *      it can use what the session already knows (the person's role, read
 *      from StaffMachine) and nothing it would have to query for.
 *   2. The transition's effect writes to the database, after the event has
 *      been answered.
 *   3. The effect's completion event records what happened, including
 *      anything only the database could find, such as an email that is
 *      already taken.
 *
 * The machine keeps the outcome and no rows. Customers stay in the database
 * and each page reads the ones it shows.
 */
export default defineMachine({
  name: 'EditorMachine',
  lifecycle: 'session',
  events: EditorEvents,
  refusals: {} as 'forbidden',
  peers: [StaffMachine],
  context: { outcome: { kind: 'none' } } as EditorContext,
  initial: 'idle',
  states: {
    idle: {
      on: {
        CREATE: {
          to: 'saving',
          when: (_ctx, _ev, { peers, refuse }) =>
            peers.StaffMachine.canEdit || refuse('forbidden', { message: NOT_ALLOWED }),
          do: begin,
          effect: (_ctx, { type: _type, ...fields }): Promise<EditorEvent> =>
            report('created', () => insertCustomer(fields)),
        },
        UPDATE: {
          to: 'saving',
          when: (_ctx, _ev, { peers, refuse }) =>
            peers.StaffMachine.canEdit || refuse('forbidden', { message: NOT_ALLOWED }),
          do: begin,
          effect: (_ctx, { type: _type, id, ...fields }): Promise<EditorEvent> =>
            report('updated', () => updateCustomer(id, fields)),
        },
        DELETE: {
          to: 'saving',
          when: (_ctx, _ev, { peers, refuse }) =>
            peers.StaffMachine.canEdit || refuse('forbidden', { message: NOT_ALLOWED }),
          do: begin,
          effect: (_ctx, ev): Promise<EditorEvent> => report('deleted', () => deleteCustomer(ev.id)),
        },
        CLEAR: (ctx) => {
          ctx.outcome = { kind: 'none' }
        },
      },
    },
    saving: {
      // A write whose process died never reports. The state gives up waiting
      // on its own, so the session is not left unable to save anything.
      after: [{ delay: 15_000, send: { type: 'FAILED', field: null, message: TOO_SLOW } }],
      on: {
        WROTE: {
          to: 'idle',
          do: (ctx, ev) => {
            ctx.outcome = { kind: 'done', did: ev.did, id: ev.id, name: ev.name }
          },
        },
        FAILED: {
          to: 'idle',
          do: (ctx, ev) => {
            ctx.outcome = { kind: 'problem', field: ev.field, message: ev.message }
          },
        },
      },
    },
  },
  selectors: {
    /** What the page that asked for a write shows. */
    outcome: (ctx): Outcome => ctx.outcome,
    done: (ctx) => (ctx.outcome.kind === 'done' ? ctx.outcome : null),
  },
})
