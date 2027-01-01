import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'
import { verifyOwnerPassword } from '../lib/site.ts'

type OwnerContext = { authed: boolean }

/** What a signed-in owner's session carries. Sign-in sets it, and it is what
 *  the outbox's access rule and this machine's `seed` read. */
export type OwnerClaims = { owner: true }

// The app's claims, said once. Every read of a session's claims is typed by
// it: `sender()`, a flow's `who.claims()`, `request.claims()`, `setClaims`.
declare module '@statorjs/stator/machine' {
  interface Register {
    claims: OwnerClaims
  }
}

const ById = v.object({ id: v.string() })

/**
 * The owner's session — authentication in a guard, authorization on every
 * privileged event (the with-auth doctrine). Moderation and retry events
 * land here first: the guard proves the sender is the owner, the emit carries
 * the decision, and a flow sends it to the shared machine it is for. Their own events are all
 * `serverOnly`, so nothing reaches them from a browser. The wire can never forge an approval —
 * an unauthenticated session fails the guard and the event doesn't commit.
 * A schema checks what a payload is made of, and nothing about who sent it.
 */
const OwnerMachine = defineMachine({
  name: 'OwnerMachine',
  lifecycle: 'session',
  events: events({
    LOGIN: browserAllowed(v.object({ password: v.string() })),
    LOGOUT: browserAllowed(),
    APPROVE_MENTION: browserAllowed(ById),
    REJECT_MENTION: browserAllowed(ById),
    RETRY_TARGET: browserAllowed(v.object({ key: v.string() })),
    PUBLISH_TARGET: browserAllowed(v.object({ postSlug: v.string(), sourceUrl: v.string(), target: v.string() })),
  }),

  emits: {
    MENTION_APPROVED: {
      payload: (_ctx: OwnerContext, ev: { id: string }) => ({ id: ev.id }),
    },
    MENTION_REJECTED: {
      payload: (_ctx: OwnerContext, ev: { id: string }) => ({ id: ev.id }),
    },
    TARGET_RETRIED: {
      payload: (_ctx: OwnerContext, ev: { key: string }) => ({ key: ev.key }),
    },
    TARGET_QUEUED: {
      payload: (
        _ctx: OwnerContext,
        ev: { postSlug: string; sourceUrl: string; target: string },
      ) => ({ postSlug: ev.postSlug, sourceUrl: ev.sourceUrl, target: ev.target }),
    },
  },

  context: { authed: false } as OwnerContext,
  initial: 'idle',
  // A fresh start for a session that is signed in begins signed in, so this
  // machine and the session's claims never disagree about who is the owner.
  seed: (session) =>
    session.claims()?.owner ? { context: { authed: true } } : undefined,
  states: {
    idle: {
      on: {
        LOGIN: {
          when: (_ctx, ev) => verifyOwnerPassword(ev.password),
          do: (ctx) => {
            ctx.authed = true
          },
        },
        LOGOUT: (ctx) => {
          ctx.authed = false
        },
        APPROVE_MENTION: { when: (ctx) => ctx.authed, emit: 'MENTION_APPROVED' },
        REJECT_MENTION: { when: (ctx) => ctx.authed, emit: 'MENTION_REJECTED' },
        RETRY_TARGET: { when: (ctx) => ctx.authed, emit: 'TARGET_RETRIED' },
        PUBLISH_TARGET: { when: (ctx) => ctx.authed, emit: 'TARGET_QUEUED' },
      },
    },
  },

  selectors: {
    authed: (ctx) => ctx.authed,
  },
})

export default OwnerMachine
