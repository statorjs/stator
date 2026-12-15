import { defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'
import { verifyOwnerPassword } from '../lib/site.ts'

/** A bounced compose submission, stashed so the re-rendered form pre-fills —
 *  server-canonical draft RECOVERY, not keystroke state (the input still owns
 *  its draft while typing; this exists only across a validation redirect).
 *  The photo file itself can't round-trip — browsers forbid pre-filling file
 *  inputs — so the text survives and the file is re-picked. */
const Draft = v.object({ title: v.string(), content: v.string(), photoAlt: v.string() })
export type ComposeDraft = v.InferOutput<typeof Draft>

type OwnerContext = { authed: boolean; draft: ComposeDraft | null }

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
    STASH_DRAFT: v.object({ draft: Draft }),
    CLEAR_DRAFT: null,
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

  context: { authed: false, draft: null } as OwnerContext,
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
        STASH_DRAFT: {
          when: (ctx) => ctx.authed,
          do: (ctx, ev) => {
            ctx.draft = ev.draft
          },
        },
        CLEAR_DRAFT: {
          when: (ctx) => ctx.authed,
          do: (ctx) => {
            ctx.draft = null
          },
        },
      },
    },
  },

  selectors: {
    authed: (ctx) => ctx.authed,
    draft: (ctx) => ctx.draft,
  },
})

export default OwnerMachine
