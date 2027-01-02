---
title: Authentication
description: "Identity is addressing: the session cookie routes each request into that browser's own machines, so most auth bugs cannot be written."
sidebar:
  order: 1
---

This recipe is the short version of the [`with-auth` example](https://github.com/statorjs/stator/tree/main/examples/with-auth) (`pnpm create stator my-app --template with-auth`). Read the example to see it run, and read this to add sign-in and sign-out to your app. Protecting pages once people are signed in is its own recipe: [Gated routes and redirects](/recipes/gated-routes-and-redirects/).

## The one idea: identity is addressing

No wire event carries a `userId`. The HttpOnly session cookie routes every request into that browser's session machines, so a session machine is the sender's identity. `CartMachine` never checks who sent `ADD`, because it can only be the sender's cart. The most common access-control bug is trusting a user id the client supplied, and here there is no parameter to forge.

## Accounts live in a database, not a machine

User accounts are reference data that no page renders live, so they belong in a database. `node:sqlite` (Node 24+) is a good default: its API is synchronous, so guards and frontmatter, which are synchronous too, can call it directly.

```ts
// lib/db.ts
import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync('app.db')
db.exec(`CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT,
  role TEXT DEFAULT 'member', pass_salt TEXT, pass_hash TEXT
)`)

export const findUserByEmail = (email: string) =>
  db.prepare('SELECT * FROM users WHERE email = ?').get(email.toLowerCase())
export const findUserById = (id: string) =>
  db.prepare('SELECT * FROM users WHERE id = ?').get(id)
```

Hash passwords with `node:crypto` scrypt, which needs no dependency.

```ts
// lib/passwords.ts
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

export function hashPassword(plain: string) {
  const salt = randomBytes(16).toString('hex')
  return { salt, hash: scryptSync(plain, salt, 64).toString('hex') }
}
export function verifyPassword(plain: string, salt: string, expected: string) {
  const actual = scryptSync(plain, salt, 64)
  const exp = Buffer.from(expected, 'hex')
  return actual.length === exp.length && timingSafeEqual(actual, exp)
}

// Constant-time verify. An unknown email still runs one scrypt against a decoy,
// so login latency doesn't reveal whether the account exists — otherwise the
// skipped derivation is a timing oracle that enumerates users.
const DECOY = hashPassword('decoy — never matches a real password')

export function verifyPasswordConstantTime(
  plain: string,
  creds: { salt: string; hash: string } | undefined,
) {
  const { salt, hash } = creds ?? DECOY
  const matched = verifyPassword(plain, salt, hash)
  return creds !== undefined && matched
}
```

## Login is a guarded transition

Credentials travel as a form, and the `LOGIN` guard verifies them. A wrong password is a guard drop: `committed: false`, and the machine does not move. Authentication fails closed.

```ts
// machines/auth.ts
import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'
import { findUserByEmail } from '../lib/db.ts'
import { verifyPasswordConstantTime } from '../lib/passwords.ts'

export default defineMachine({
  name: 'AuthMachine',
  lifecycle: 'session',
  events: events({
    LOGIN: browserAllowed(v.object({ email: v.string(), password: v.string() })),
    LOGOUT: browserAllowed(),
  }),
  context: { userId: '', name: '', role: '' },
  initial: 'anonymous',
  states: {
    anonymous: {
      on: {
        LOGIN: {
          // Constant-time: an unknown email still runs one (decoy) scrypt, so
          // response latency can't be used to enumerate accounts.
          when: (_ctx, ev) => {
            const u = findUserByEmail(ev.email)
            return verifyPasswordConstantTime(ev.password, u && { salt: u.pass_salt, hash: u.pass_hash })
          },
          do: (ctx, ev) => {
            // Guard passed — identity comes from the DB ROW, not the event.
            const u = findUserByEmail(ev.email)!
            ctx.userId = u.id; ctx.name = u.name; ctx.role = u.role
          },
          to: 'authenticated',
        },
      },
    },
    authenticated: { on: { LOGOUT: { to: 'anonymous', do: (ctx) => {
      ctx.userId = ''; ctx.name = ''; ctx.role = ''
    } } } },
  },
  selectors: {
    isAuthenticated: (ctx) => ctx.userId !== '',
    isAdmin: (ctx) => ctx.role === 'harbormaster',
  },
})
```

The password passes through one event into one guard. Events are not persisted (only context snapshots are), and context stores identity, never the credential.

:::danger[The one anti-pattern]
Never give a session machine a bare identity-granting event like `SET_IDENTITY { userId, role }`. Anything a machine handles can be sent from browser devtools through `/__events`, so that event is instant privilege escalation. An event must either **prove itself** (`LOGIN` carries credentials) or **grant nothing**. The framework rejects its own reserved `@`-prefixed events at `/__events`, but it cannot stop you from writing a forgeable event, so this rule is yours to keep. The one exception is an event marked [`serverOnly`](/recipes/server-only-events/), which is refused from every browser. The [async database](#with-an-async-database-the-route-verifies) section below uses one.
:::

## The sign-in route writes claims

The form posts to a route. The route sends `LOGIN` to the session's own machine, and when the guard lets it through it writes the session's **claims**.

```ts
// routes/auth/login.ts
import { defineApiRoute, safeLocalPath } from '@statorjs/stator/server'
import * as v from 'valibot'
import { findUserByEmail } from '../../lib/db.ts'
import AuthMachine from '../../machines/auth.ts'

export const POST = defineApiRoute({
  machines: [AuthMachine],
  body: v.object({ email: v.string(), password: v.string() }),
  handler: async (request, { dispatch, rotateSession, setClaims, cookies }) => {
    const { email, password } = request.body
    const { committed } = await dispatch(AuthMachine, { type: 'LOGIN', email, password })
    if (!committed) {
      // A guard drop is a wrong password. No claims, no rotation.
      return { refusal: { code: 'bad-credentials', message: "That email/password combination didn't check out." } }
    }

    // The claims come from the row the guard checked, never from the form.
    const user = findUserByEmail(email)
    if (user) setClaims({ userId: user.id, role: user.role })
    rotateSession()

    // Back to the page that sent the visitor here, and only to a path on this site.
    const returnTo = cookies.get('returnTo')
    cookies.delete('returnTo', { path: '/' })
    return { directives: [{ type: 'navigate', to: safeLocalPath(returnTo) }] }
  },
})
```

Claims are a small fact about who the session is, kept by the framework beside the session's machines. Middleware reads them to gate a path, a shared machine's `access` rule reads them to decide who may reach it, and `seed` reads them below. `AuthMachine` stays the source of truth. The claims hold only `{ userId, role }`, written from the database row, so nothing a browser sends ends up in them. [Middleware](/guides/middleware/) covers claims, session rotation and cookies in full.

`rotateSession()` moves the session to a fresh id, so a cookie captured while anonymous is worthless after sign-in.

The sign-in form posts with `data-stator-enhance`, so the refusal is shown in the form with the email still typed. The message names no field: which of the two was wrong is not the visitor's to know. [Forms and inputs](/guides/forms-and-inputs/) covers the form's side.

A deploy that changes `machines/auth.ts` discards its stored state, and the claims are what is left. `seed` runs on a fresh start, before the first render, and reads the row again from the claims' `userId`:

```ts
// machines/auth.ts
seed: (session) => {
  const me = session.claims()
  const user = me && findUserById(me.userId)
  return user
    ? { state: 'authenticated', context: { userId: user.id, name: user.name, role: user.role } }
    : undefined
},
```

A session that still has its stored state is never seeded. [Persistence](/guides/persistence/) covers `seed` and what survives a deploy.

## With an async database, the route verifies

A guard is synchronous, so the guarded `LOGIN` above needs a driver that answers without `await`. Postgres and most hosted databases are async. With one of those, the check moves to the sign-in route, which can await:

1. The route awaits your lookup and constant-time verify. A wrong password returns a `refusal` and sets no claims.
2. On a match it calls `setClaims` with what the first render needs, such as `{ staffId, name, role }`, then `rotateSession()`.
3. A [flow](/guides/flows/) from `Sessions` on `claimsChanged` sends the machine a `SIGNED_IN` event that carries the claims.
4. The machine's `seed` returns the claims as they stand, because `seed` is synchronous too and cannot read the row again.

**`SIGNED_IN` must be marked [`serverOnly`](/recipes/server-only-events/).** It is the bare identity-granting event the warning above describes, and the mark is what makes it allowed: only server code can send it, and here that is the flow. The password stays in the handler and never becomes an event. The claims are trusted for the life of the session, so read [Persistence](/guides/persistence/) for what that means when the row changes.

A visitor who is not signed in is sent to the sign-in page by middleware, and that request may create a session. That is intended.

The [`backoffice` example](https://github.com/statorjs/stator/tree/main/examples/backoffice) runs this version against Postgres: see `machines/staff.ts`, `routes/auth/login.ts` and `flows/office.ts`.

## Register: hash at the edge

Registration is the one place the plaintext password exists. It lives in a single handler scope and is hashed before anything else touches it. The route then signs the new user in through the same guarded `LOGIN`.

```ts
// routes/auth/register.ts
import { randomUUID } from 'node:crypto'
import { defineApiRoute } from '@statorjs/stator/server'
import { createUser, findUserByEmail } from '../../lib/db.ts'
import { hashPassword } from '../../lib/passwords.ts'
import AuthMachine from '../../machines/auth.ts'

export const POST = defineApiRoute({
  machines: [AuthMachine],
  // A valibot object: a lowercased email, a name, a password of 8 or more.
  body: Registration,
  handler: async (request, { dispatch, rotateSession, setClaims }) => {
    const { email, name, password } = request.body
    if (findUserByEmail(email)) {
      return {
        refusal: {
          code: 'exists',
          issues: [{ path: ['email'], message: 'An account with that email already exists. Sign in instead.' }],
        },
      }
    }

    const { salt, hash } = hashPassword(password) // plaintext dies here
    createUser({ id: `u-${randomUUID()}`, email, name, pass_salt: salt, pass_hash: hash })

    await dispatch(AuthMachine, { type: 'LOGIN', email, password })
    const user = findUserByEmail(email)
    if (user) setClaims({ userId: user.id, role: user.role })
    rotateSession()
    return { directives: [{ type: 'navigate', to: '/' }] }
  },
})
```

## Authorization is guards

When a guard needs a fact that lives in an async database, [Authorization with a database](/recipes/authorization-with-a-database/) has the three ways to get it there.

**The state chart is the ACL.** Posting exists only in the `authenticated` state, so an anonymous `POST_NOTICE` is not a transition. To audit your attack surface, read the chart: every state, every accepted event, every guard.

**Guards are the security of the app.** A page that hides a button protects nothing, because anyone can send the button's event without the page. The guard on the transition is the only thing that decides whether it happens, so every event that not everyone may send needs one.

**Role and ownership** are guard conditions:

```ts
// role — harbormaster only:
MODERATE: { when: (ctx) => ctx.role === 'harbormaster', emit: 'moderationRequested' },

// ownership, on the machine that holds the notices:
WITHDRAW: {
  when: (ctx, ev) => ctx.notices.some((n) => n.id === ev.noticeId && n.authorId === ev.requesterId),
  do: (ctx, ev) => { /* remove */ },
},
```

**`requesterId` is in the event, and it is safe only because of who sends the event.** `WITHDRAW` is declared `serverOnly<{ noticeId: string; requesterId: string }>()`, so no browser can post it. A flow sends it, from a fact the signed-in person's own session machine announced, and that machine put its own id in the fact. Marked `browserAllowed`, the same guard would let anyone withdraw anyone's notice by typing an id. On a machine a browser does send to, read the person from [`sender()`](/reference/machine/#reading-who-sent-the-event) and take no id from the event.

**A shared machine belongs to no session, so identity is not addressing there.** Its `access` rule says who may reach it, every event only the server sends is marked `serverOnly`, and a guard reads who sent an event from `sender()` and never from the event. [Shared machines](/guides/shared-machines/) covers all three.

## Identity in emits comes from context, never the event

When identity must cross into shared state, such as a member posting to a shared board, the emit's **payload selector stamps identity from the machine's own context**, never from the client's event. `grep "payload:" machines/` is your complete identity audit.

```ts
emits: {
  noticePosted: {
    payload: (ctx, ev) => ({
      authorId: ctx.userId,   // ← server context. NOT ev.authorId.
      title: ev.title,
    }),
  },
},
```

A hostile client can put `authorId: 'someone-else'` in the event. The selector does not read it.

A [flow](/guides/flows/) carries the fact to the shared board. The board's events are all `serverOnly`, so the flow is the only road to it and nothing arrives that `AuthMachine` did not first allow.

## Sign out everywhere

A sign-out route calls `rotateSession({ clear: true })`, which deletes the state of the session the request came in on and issues a fresh anonymous id. Ending other sessions, such as every browser a member left signed in, takes a machine that announces a fact and a flow that hears it.

The member's own `AuthMachine` announces it. The event carries nothing, and the payload is the machine's own `userId`:

```ts
// machines/auth.ts
events: events({
  // ...
  SIGN_OUT_EVERYWHERE: browserAllowed(),
}),
emits: {
  // The member whose sessions end is THIS session's member. There is no id
  // in the event for a browser to swap.
  signedOutEverywhere: { payload: (ctx) => ({ userId: ctx.userId }) },
},
states: {
  // ...
  authenticated: {
    on: {
      // Exists only in `authenticated`, so an anonymous session cannot announce it.
      SIGN_OUT_EVERYWHERE: { emit: 'signedOutEverywhere' },
    },
  },
},
```

```ts
// flows/sessions.ts
import { defineFlow, endSessions } from '@statorjs/stator/server'
import AuthMachine from '../machines/auth.ts'

/** What sign-in writes to a session's claims. */
interface Claims {
  userId: string
  role: string
}

/** Every session signed in as this member is ended, this browser's included. */
export const signOutEverywhere = defineFlow({
  from: AuthMachine,
  event: 'signedOutEverywhere',
  send: (who) => endSessions({ userId: who.userId }),
})
```

```ts
// routes/profile/sign-out-everywhere.ts
import { defineApiRoute } from '@statorjs/stator/server'
import AuthMachine from '../../machines/auth.ts'

export const POST = defineApiRoute({
  machines: [AuthMachine],
  handler: async (_request, { dispatch }) => {
    await dispatch(AuthMachine, { type: 'SIGN_OUT_EVERYWHERE' })
    return { directives: [{ type: 'navigate', to: '/login' }] }
  },
})
```

`endSessions({ userId })` ends every session whose claims hold that value. Each is refused from that moment and its live pages are disconnected at once. `endSession(ref)` ends one session. [Ending another session](/reference/server/#ending-another-session) has the rules for both.

:::danger[The machine's guard is the only thing deciding who may end sessions]
Ending somebody's sessions is the most dangerous thing in this app, and **nothing in the flow or the route decides who may do it**. The route names no user. The flow acts on whatever fact it hears. The decision is made where the fact is announced: `AuthMachine` announces `signedOutEverywhere` only from `authenticated`, with a `userId` that is its own, so a member can end their own sessions and nobody else's.

If you add a way to sign another person out, such as an admin suspending an account, write the guard on the machine that announces it. That guard is all that stands between any signed-in member and everyone's sessions. An `endSessions` in a flow whose source announces the fact unguarded, or with an id taken from an event's payload, lets anyone end anyone's session.
:::

The framework also ends a session itself when its time runs out, and a flow can hear that as it hears a sign-out. See [Persistence](/guides/persistence/).

## Bonus: private content never crosses the wire

To show members more than visitors, filter on the server with a selector that takes the viewer as an argument. A visitor's HTML and live updates do not contain members-only content: it is absent, not hidden.

```ts
selectors: {
  visibleTo: (ctx) => (isMember: boolean) =>
    ctx.notices.filter((n) => isMember || n.visibility === 'public'),
}
```

```astro
{each(read(board, (b) => b.visibleTo(isMember)), (n) => (/* … */), { key: (n) => n.id })}
```

## In production you'd add

The example leaves these out. A real app wants them:

- **Rate limiting** on login. Without per-IP limits in front, `/__events` is a brute-force channel for the `LOGIN` guard.
- **Account enumeration.** Login is constant-time above, but registration still reveals whether an email is taken (the `exists` refusal). Swap it for an email-verification step if enumeration matters.
- **Durable "remember me"** if logins should outlive the session TTL: store hashed tokens per user, re-authenticate on a fresh session, and revoke server-side. A first-class token cookie is not built. It is a roadmap candidate.
- **Role revocation.** Context and claims copy the role at login, so demoting a user in the database does not reach their live session. End that person's sessions so they sign in again. It is the shape of [sign out everywhere](#sign-out-everywhere): the machine that records the demotion announces it, behind a guard that lets only an admin through, and a flow returns `endSessions({ userId })`.
- **A login CSRF token.** The framework rejects cross-site writes and needs no per-form token for them, as [Middleware](/guides/middleware/) explains. Login CSRF, which makes a victim's browser sign in as the attacker, is not fully covered by `SameSite` alone. Add a per-form token on the login route if it is in scope for you.
- **Password reset** via your mailer, and HTTPS. The session cookie is `Secure` under `NODE_ENV=production`.
- **`STATOR_SECRET`** on every deployment. The session cookie is signed with it, and an app does not start in production without one. `stator secret` prints a new one.
