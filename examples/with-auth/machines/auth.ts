import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'
import { findUserByEmail, findUserById, updateUserName } from '../lib/db.ts'
import { verifyPasswordConstantTime } from '../lib/passwords.ts'

/**
 * The session's identity — TEACHING MOMENT #1: identity is ADDRESSING.
 * There is no userId on any wire event; this machine simply *is* the
 * sending browser's session, keyed by the HttpOnly session cookie. Once
 * context says who you are, every later event from this session carries
 * that identity implicitly.
 *
 * TEACHING MOMENT #2: LOGIN is a guarded transition — authentication IS authorization's little
 * sibling here. The guard verifies credentials against the database
 * (sync SQLite + scrypt, both fine in a guard); a wrong password is a
 * guard drop: `committed: false`, no state change, nothing to forge.
 *
 * ANTI-PATTERN WARNING: never give a session machine a bare
 * "SET_IDENTITY {userId, role}" event. The wire accepts any event a page
 * sends, with whatever payload the browser chooses, so an event must either
 * prove itself (LOGIN carries the password) or grant nothing.
 */

// A schema checks what a payload is made of, before any guard runs. It says
// nothing about who is sending: that is the chart's job, below.
const NoticeId = v.object({ noticeId: v.string() })

const AuthEvents = events({
  LOGIN: browserAllowed(v.object({ email: v.string(), password: v.string() })),
  LOGOUT: browserAllowed(),
  SIGN_OUT_EVERYWHERE: browserAllowed(),
  SET_NAME: browserAllowed(v.object({ name: v.string() })),
  POST_NOTICE: browserAllowed(v.object({ title: v.string(), body: v.string(), membersOnly: v.boolean() })),
  WITHDRAW_NOTICE: browserAllowed(NoticeId),
  MODERATE: browserAllowed(v.object({ noticeId: v.string(), action: v.picklist(['pin', 'remove']) })),
  WATCH: browserAllowed(NoticeId),
  UNWATCH: browserAllowed(NoticeId),
})
// Named so an effect's return type can say it.
type AuthEvent = typeof AuthEvents

export default defineMachine({
  name: 'AuthMachine',
  lifecycle: 'session',
  events: AuthEvents,
  emits: {
    // TEACHING MOMENT #4: identity in emit payloads comes from THIS
    // machine's own context — never from the client's event. The payload
    // selector runs server-side after the guard passed; it is the trust
    // boundary between "a browser said" and "the server knows".
    noticePosted: {
      payload: (ctx, ev: { title: string; body: string; membersOnly: boolean }) => ({
        authorId: ctx.userId,
        authorName: ctx.name,
        title: ev.title,
        body: ev.body,
        visibility: ev.membersOnly ? ('members' as const) : ('public' as const),
      }),
    },
    withdrawRequested: {
      payload: (ctx, ev: { noticeId: string }) => ({
        noticeId: ev.noticeId,
        requesterId: ctx.userId,
      }),
    },
    moderationRequested: {
      payload: (_ctx, ev: { noticeId: string; action: 'pin' | 'remove' }) => ({
        noticeId: ev.noticeId,
        action: ev.action,
      }),
    },
    // The member whose sessions are to end is THIS session's member. The
    // event carries nothing, so there is no id for a browser to swap.
    signedOutEverywhere: {
      payload: (ctx) => ({ userId: ctx.userId }),
    },
    watchToggled: {
      payload: (ctx, ev: { noticeId: string; type: string }) => ({
        userId: ctx.userId,
        noticeId: ev.noticeId,
        watching: ev.type === 'WATCH',
      }),
    },
  },
  context: { userId: '', name: '', role: '' },
  initial: 'anonymous',
  // TEACHING MOMENT #7: a fresh start is not a sign-out. Machine state is
  // working state — a deploy that changes this file, or the session TTL, or a
  // flushed store, discards the snapshot — but the session's CLAIMS survive
  // (they are what middleware gates on). `seed` runs on every fresh start,
  // synchronously, before the first render: claims name the user, the row is
  // read again so nothing is trusted from a cookie, and the session starts
  // `authenticated` instead of flashing the sign-in form. A snapshot that
  // hydrates is never seeded — the snapshot is the state.
  seed: (session) => {
    const me = session.claims()
    const user = me && findUserById(me.userId)
    return user
      ? { state: 'authenticated', context: { userId: user.id, name: user.name, role: user.role } }
      : undefined
  },
  states: {
    anonymous: {
      on: {
        LOGIN: {
          // Authentication as a guard: wrong credentials = committed:false.
          // Constant-time: an unknown email still runs one scrypt (decoy), so
          // response latency doesn't reveal whether the account exists.
          when: (_ctx, ev) => {
            const user = findUserByEmail(ev.email)
            return verifyPasswordConstantTime(
              ev.password,
              user && { salt: user.pass_salt, hash: user.pass_hash },
            )
          },
          do: (ctx, ev) => {
            // Guard passed — identity facts come from the DATABASE ROW, not
            // the event. (The password is never written anywhere: events
            // aren't persisted, only context snapshots are.)
            const user = findUserByEmail(ev.email)
            if (user) {
              ctx.userId = user.id
              ctx.name = user.name
              ctx.role = user.role
            }
          },
          to: 'authenticated',
        },
      },
    },
    authenticated: {
      on: {
        LOGOUT: {
          to: 'anonymous',
          do: (ctx) => {
            ctx.userId = ''
            ctx.name = ''
            ctx.role = ''
          },
        },
        SET_NAME: {
          when: (_ctx, ev) => ev.name.trim().length > 0,
          do: (ctx, ev) => {
            ctx.name = ev.name.trim()
          },
          // The database write belongs in an effect — the sanctioned home
          // for side effects (actions must stay pure state mutations).
          effect: async (ctx, _ev, _meta): Promise<AuthEvent | null> => {
            updateUserName(ctx.userId, ctx.name)
            return null
          },
        },
        // TEACHING MOMENT #3 (half one): posting requires being logged in —
        // the state chart itself is the authorization (these transitions
        // don't exist in `anonymous`).
        POST_NOTICE: {
          when: (_ctx, ev) => ev.title.trim().length > 0,
          emit: 'noticePosted',
        },
        WITHDRAW_NOTICE: {
          emit: 'withdrawRequested',
        },
        MODERATE: {
          // TEACHING MOMENT #3 (half two): role checks are plain guards.
          when: (ctx) => ctx.role === 'harbormaster',
          emit: 'moderationRequested',
        },
        WATCH: { emit: 'watchToggled' },
        UNWATCH: { emit: 'watchToggled' },
        // TEACHING MOMENT #10: this transition is the whole of who may end a
        // member's sessions. It exists only here, in `authenticated`, so an
        // anonymous session cannot announce it. `flows/sessions.ts` ends
        // every session signed in as the member it names.
        SIGN_OUT_EVERYWHERE: { emit: 'signedOutEverywhere' },
      },
    },
  },
  selectors: {
    isAuthenticated: (ctx) => ctx.userId !== '',
    userId: (ctx) => ctx.userId,
    name: (ctx) => ctx.name,
    isHarbormaster: (ctx) => ctx.role === 'harbormaster',
  },
})
