import { defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'
import { verifyOwnerPassword } from '../lib/site.ts'

type OwnerContext = { authed: boolean }

const ById = v.object({ id: v.string() })

/**
 * The owner's session — authentication in a guard, authorization on every
 * privileged event (the with-auth doctrine). Moderation and retry events
 * land here first because sessions can't dispatch to app machines directly:
 * the guard proves the sender is the owner, the emit carries the decision,
 * and the app machines subscribe. The wire can never forge an approval —
 * an unauthenticated session fails the guard and the event doesn't commit.
 * A schema checks what a payload is made of, and nothing about who sent it.
 */
const OwnerMachine = defineMachine({
  name: 'OwnerMachine',
  lifecycle: 'session',
  events: events({
    LOGIN: v.object({ password: v.string() }),
    LOGOUT: null,
    APPROVE_MENTION: ById,
    REJECT_MENTION: ById,
    RETRY_TARGET: v.object({ key: v.string() }),
    PUBLISH_TARGET: v.object({ postSlug: v.string(), sourceUrl: v.string(), target: v.string() }),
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
