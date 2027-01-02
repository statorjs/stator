import { defineMachine, events, type SessionRef, serverOnly } from '@statorjs/stator/machine'
import { cleanSignature } from '../lib/rules.ts'

export type Entry = {
  id: string
  name: string
  message: string
  signedAt: number
}

export type BookContext = {
  entries: Entry[]
  /** Who signed each entry still in the book, by entry id, for their own
   *  thank-you note. It leaves with the entry, so it never grows past the book. */
  signedBy: Record<string, SessionRef>
}

/** The book keeps its latest signatures; older ones fall off the end. */
export const MAX_ENTRIES = 100

function genId(): string {
  return Math.random().toString(36).slice(2, 10)
}

/** The shared book — one instance for every visitor, persisted across
 *  restarts. A signature arrives from the form's route, and the rules run on
 *  arrival. */
export default defineMachine({
  name: 'BookMachine',
  lifecycle: 'shared',
  // The guestbook is public.
  access: () => true,
  persist: true,
  // Sent by the form's route and never by a browser, so it is `serverOnly`:
  // typed, with no validator to run.
  events: events({ SIGN: serverOnly<{ name: string; message: string }>() }),

  context: { entries: [], signedBy: {} } as BookContext,
  initial: 'open',
  states: {
    open: {
      on: {
        SIGN: (ctx, ev, { sender }) => {
          const sig = cleanSignature(ev.name, ev.message)
          if (!sig) return
          const id = genId()
          ctx.entries.unshift({ id, name: sig.name, message: sig.message, signedAt: Date.now() })
          // The framework says which session the form came from.
          const from = sender()
          if (!from.system && from.session) ctx.signedBy[id] = from.session
          for (const gone of ctx.entries.splice(MAX_ENTRIES)) delete ctx.signedBy[gone.id]
        },
      },
    },
  },

  selectors: {
    entries: (ctx) => ctx.entries,
    count: (ctx) => ctx.entries.length,
    /** Whether a session has an entry in the book. A page passes its own
     *  viewer, `Stator.request.session`. */
    hasSigned: (ctx) => (session: SessionRef | undefined) =>
      session !== undefined && Object.values(ctx.signedBy).includes(session),
  },
})
