import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import * as v from 'valibot'
import { postBySlug } from '../lib/db.ts'
import { SITE_ORIGIN, slugOfTarget } from '../lib/site.ts'
import { requestError } from '../lib/webmention.ts'

/**
 * The webmention endpoint's gateway — anonymous strangers POST here, so the
 * event lands in a throwaway session machine whose GUARD is the spec's
 * request validation: two http(s) URLs, target on this site, target names a
 * real post. The schema in `events()` runs first, when the endpoint
 * dispatches, so the guard reads three strings. The mentions machine takes
 * nothing from a browser: a guarded emit is the door, and the wire can't forge
 * its way past the guard.
 */
const ReceiverMachine = defineMachine({
  name: 'ReceiverMachine',
  lifecycle: 'session',
  events: events({
    // Only the endpoint sends it, with an id the server made. A browser that
    // posted it to /__events could name its own.
    RECEIVE: serverOnly(v.object({ id: v.string(), source: v.string(), target: v.string() })),
  }),

  emits: {
    MENTION_RECEIVED: {
      payload: (_ctx: Record<string, never>, ev: { id: string; source: string; target: string }) => ({
        id: ev.id,
        source: ev.source,
        target: ev.target,
        postSlug: slugOfTarget(ev.target) ?? '',
      }),
    },
  },

  context: {},
  initial: 'open',
  states: {
    open: {
      on: {
        RECEIVE: {
          when: (_ctx, ev) => {
            if (requestError(ev.source, ev.target, SITE_ORIGIN) !== null) return false
            const slug = slugOfTarget(ev.target)
            return slug !== null && postBySlug(slug) !== null
          },
          emit: 'MENTION_RECEIVED',
        },
      },
    },
  },

  selectors: {},
})

export default ReceiverMachine
