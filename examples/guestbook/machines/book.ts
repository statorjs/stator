import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import { cleanSignature } from '../lib/rules.ts'

export type Entry = {
  id: string
  name: string
  message: string
  signedAt: number
}

type BookContext = { entries: Entry[] }

/** The book keeps its latest signatures; older ones fall off the end. */
export const MAX_ENTRIES = 100

function genId(): string {
  return Math.random().toString(36).slice(2, 10)
}

/** The shared book — one instance for every visitor, persisted across
 *  restarts. Sessions can't dispatch here directly; signatures arrive from
 *  the flow in `flows/book.ts`, and the rules run again on arrival. */
export default defineMachine({
  name: 'BookMachine',
  lifecycle: 'shared',
  // The guestbook is public.
  access: () => true,
  persist: true,
  // Sent by a flow and never by a browser, so it is `serverOnly`: typed,
  // with no validator to run.
  events: events({ RECORD_SIGNATURE: serverOnly<{ name: string; message: string }>() }),

  context: { entries: [] } as BookContext,
  initial: 'open',
  states: {
    open: {
      on: {
        RECORD_SIGNATURE: (ctx, ev) => {
          const sig = cleanSignature(ev.name, ev.message)
          if (!sig) return
          ctx.entries.unshift({
            id: genId(),
            name: sig.name,
            message: sig.message,
            signedAt: Date.now(),
          })
          if (ctx.entries.length > MAX_ENTRIES) ctx.entries.length = MAX_ENTRIES
        },
      },
    },
  },

  selectors: {
    entries: (ctx) => ctx.entries,
    count: (ctx) => ctx.entries.length,
  },
})
