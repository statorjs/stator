---
title: Authorization with a database
description: "A guard is synchronous and a database is not. Put the role in the session's claims, give each admin a machine of their own, and let the write itself carry the final condition."
sidebar:
  order: 1.5
---

A guard is synchronous. It cannot `await` a query, and most databases answer no other way. A framework that reads the current user from the database on every request has no such limit, so the first permission check you port looks impossible: the role is in a table and the guard cannot read it.

Four tools answer it, and one small app uses all of them:

- **Claims hold what a guard reads about the sender.** The sign-in route awaits the database and copies the role into the session's claims.
- **An admin has a machine of their own.** A session machine whose `access` rule lets in admins alone. A viewer's session is never handed it.
- **The organization's list is a copy every machine reads.** A [machine with a key](/guides/shared-machines/#an-instance-per-key) per organization loads its members, and the admin's machine reads it through `peers`.
- **The write is the authoritative check.** The admin's machine waits in a state while the database answers. The SQL carries the condition again and writes the audit row in the same transaction.

The app is a back office where an admin suspends a staff member. That action takes the target's id from the event, which looks like it breaks the rule that identity never comes from a payload. It does not, and the guard below shows why. The blocks leave out imports and some comments. [Where a write goes](/guides/writing-data/) has the shape in general.

The [`backoffice` example](https://github.com/statorjs/stator/tree/main/examples/backoffice) runs it against Postgres, for suspending a staff member and for every change to a customer.
## Sign in: await the database, write the claims

The route is where the waiting happens. `authenticate` reads the staff row and answers the claims that row earns:

```ts
// routes/auth/login.ts
import { defineApiRoute } from '@statorjs/stator/server'
import * as v from 'valibot'
import { authenticate } from '../../lib/staff.ts'

export const POST = defineApiRoute({
  body: v.object({ email: v.string(), password: v.string() }),
  handler: async (request, { rotateSession, setClaims }) => {
    // The route awaits the database. A guard cannot.
    const claims = await authenticate(request.body.email, request.body.password)
    if (!claims) {
      return {
        refusal: { code: 'bad-credentials', message: 'That email and password do not match an account.' },
      }
    }
    // The role is copied from the row into the session, where a guard reads it.
    setClaims(claims)
    rotateSession()
    return { directives: [{ type: 'navigate', to: '/' }] }
  },
})
```

The claims type is registered once, in the file whose query fills it. This block leaves that query out:

```ts
// lib/staff.ts
export type Role = 'admin' | 'member'

/** What sign-in writes to a session's claims, from the staff row. */
export type Claims = { staffId: number; name: string; org: string; role: Role }

// The app's claims, said once. `sender()`, a flow's `who.claims()`,
// `request.claims()`, `setClaims` and `endSessions` are typed by it.
declare module '@statorjs/stator/machine' {
  interface Register {
    claims: Claims
  }
}
```

Every value in the claims comes from the row. Nothing the form sent ends up there. [Middleware](/guides/middleware/) covers claims and session rotation.

**The claims are a copy, and a copy goes stale.** The session keeps saying `admin` after the row says otherwise. The rest of the recipe is what makes that safe.

## The list every machine reads

The organization's members are one shared machine per organization. `load` reads them before the first page or machine reaches an instance. Nothing in a browser sends to it: it changes when a flow tells it what the database took.

```ts
// machines/org-staff.ts
export default defineMachine({
  name: 'OrgStaff',
  lifecycle: 'shared',
  key: OrgId,
  access: (claims: Claims | undefined, key: string) => claims?.org === key,
  events: events({ MEMBER_SUSPENDED: serverOnly<{ id: number }>() }),
  // The key is the organization. One with nobody in it does not exist.
  load: async (org) => {
    const members = await orgMembers(org)
    return members.length > 0 ? { context: { members } } : undefined
  },
  // …
})
```

- `access` is given the key, so a session reaches its own organization's instance and no other.
- `load` answers `undefined` for an organization with no staff, so a made-up key starts nothing.
- `MEMBER_SUSPENDED` is `serverOnly`. A browser that could send it could mark a colleague suspended by typing it.

## A machine only admins are handed

```ts
// machines/staff-admin.ts
export default defineMachine({
  name: 'StaffAdmin',
  lifecycle: 'session',
  access: (claims: Claims | undefined) => claims?.role === 'admin',
  // The organization's list, read by the guard. One copy, whoever reads it.
  peers: (who) => [OrgStaff.at(who.claims<Claims>()?.org)],
  events: events({
    /** Suspend one person. The id is the target's, never the sender's. */
    SUSPEND: browserAllowed(v.object({ id: v.pipe(v.number(), v.integer()) })),
    // What the database said.
    SUSPENDED: serverOnly<{ id: number; entry: Entry }>(),
    SUSPEND_REFUSED: serverOnly<Record<never, never>>(),
  }),
  refusals: {} as 'yourself' | 'not-a-member' | 'busy',
  // …
})
```

`access` is the role check, and it is the only one in the chart. A viewer's page cannot name this machine, and a viewer's browser that posts `SUSPEND` to it is refused with a `403` before any guard runs. The page asks before it reads, and draws the buttons only for an admin:

```astro
const [members, admin] = Stator.machines((request) => [OrgStaff.at(request.claims()?.org), StaffAdmin])
if (!Stator.request.canReach(members)) return Stator.response.redirect('/login', 303)
const isAdmin = Stator.request.canReach(admin)
```

## The guard: who asks, and who is named

```ts
// machines/staff-admin.ts
ready: {
  on: {
    SUSPEND: {
      when: (_ctx, ev, { claims, peers, refuse }) => {
        if (ev.id === claims()?.staffId) return refuse('yourself')
        // Who is named comes from the event, so it is checked against
        // this organization's list.
        const target = peers.OrgStaff?.members.find((m) => m.id === ev.id)
        if (!target) return refuse('not-a-member')
        return !target.suspended
      },
      to: 'suspending',
      do: (ctx, ev) => {
        ctx.asked = ev.id
      },
    },
  },
},
```

The rule is that an event never says who its sender is. It may say who it is about. The two are kept apart here:

- **The actor is the machine's own session.** The role came through `access`, and the admin's id is `claims().staffId`. The event has no field for either.
- **The target comes from the event, and is treated as untrusted.** It is an id a browser typed. The guard accepts it only when it names a member of the list the admin's own claims name. An id from another organization is refused with `not-a-member`.

:::danger[An id in an event is a claim about a record, never proof of anything]
Every event that names somebody else needs both halves: a check on who may act, and a check against the records for whom they may act on. Leave out the second and any admin can suspend anyone in any organization by changing a number. `browserAllowed` and `access` supply only the first.
:::

## Waiting on the database is a state

```ts
// machines/staff-admin.ts
suspending: {
  entry: async (ctx, meta): Promise<StaffAdminEvent | null> => {
    const me = meta.session?.claims<Claims>()
    if (ctx.asked === null || !me) return null
    try {
      const result = await suspendMember(me.org, me.staffId, ctx.asked)
      return result.ok ? { type: 'SUSPENDED', id: ctx.asked, entry: result.entry } : { type: 'SUSPEND_REFUSED' }
    } catch {
      return { type: 'SUSPEND_REFUSED' }
    }
  },
  on: {
    // One at a time: a second is turned away, with why.
    SUSPEND: { when: (_ctx, _ev, { refuse }) => refuse('busy', { message: BUSY }) },
    SUSPENDED: { to: 'ready', do: (ctx) => { ctx.asked = null }, emit: 'MEMBER_SUSPENDED' },
    SUSPEND_REFUSED: { to: 'ready', do: (ctx) => { ctx.refused = ctx.asked; ctx.asked = null } },
  },
},
```

The answer to the click is the commit into `suspending`, so the row shows "Suspending…" at once. What the database said arrives later over the page's live connection, so the staff page is `// @stator live`. Only this admin waits: another admin's machine is their own.

The write asks the table again:

```ts
// lib/staff.ts
export function suspendMember(org: string, by: number, id: number): Promise<SuspendResult> {
  return transaction(async (tx) => {
    const { rows } = await tx.sql<{ name: string }>`
      update staff set suspended = true
      where id = ${id} and org = ${org} and not suspended
        and exists (
          select 1 from staff
          where id = ${by} and org = ${org} and role = 'admin' and not suspended
        )
      returning name`
    if (!rows[0]) return { ok: false }
    return { ok: true, entry: await note(tx, org, by, `suspended ${rows[0].name}`) }
  })
}
```

- `org` and `by` are the admin's own claims. Only `id` came from the event, and the `where` clause pins it to the organization.
- The `exists` clause asks whether the actor is an admin today. An admin demoted an hour ago still holds a session that says `admin`, so `access` and the guard let the event through. The update matches no row, the machine gets `SUSPEND_REFUSED`, and nothing is written.
- The audit row is written in the same transaction. **The audit trail belongs in the database.** A machine's state is working state and is discarded when its code changes, as [Where data lives](/recipes/where-data-lives/) explains.

## The fact, once the row is written

`MEMBER_SUSPENDED` is announced on `SUSPENDED`, the database's answer. A [flow](/guides/flows/) hears it:

```ts
// flows/office.ts
export const memberSuspended = defineFlow({
  from: StaffAdmin,
  event: 'MEMBER_SUSPENDED',
  when: (_gone, { who }) => who.claims()?.org,
  send: (gone, _helpers, org) => [
    endSessions({ staffId: gone.staffId, org }),
    to(OrgStaff.at(org), { type: 'MEMBER_SUSPENDED', id: gone.staffId }),
    to(OrgAudit.at(org), { type: 'NOTED', entry: gone.entry }),
  ],
})
```

**The fact is announced on `SUSPENDED`, and never on `SUSPEND`.** A fact on `SUSPEND` would end sessions on the strength of stale claims, for a write the database may refuse. On `SUSPENDED` the sessions end because a row changed.

`endSessions` ends every session whose claims match: each browser the person left signed in. The organization is the one the admin's own claims name, so the match cannot leave it. [Ending another session](/reference/server/#ending-another-session) has the rules. This is the fix for stale claims in general: a changed role is the same shape.

## What to watch for

- **Sign-in must refuse a suspended account.** Ending sessions does nothing if the person can sign straight back in. Here `authenticate` selects `where email = … and not suspended`.
- **Every write to what the claims copy needs its fact and its flow.** A script or an admin tool that changes a role in the table directly leaves sessions with the old claims. The SQL condition still stops their writes. It does not stop what they can read.
- **A guard that passes is not a write that happened.** Show the `refused` state. A refusal from the write usually means the sender's own claims are stale.
- **The member list is a copy too.** `load` reads it when an instance is first reached. Anything else that adds or removes staff must send it a `serverOnly` event, or the guard refuses a person hired a minute ago.
- **An entry effect runs again after a crash.** If the process stops mid-write, the transaction rolls back or commits whole, and the next restore of `suspending` asks again. Here a second run after a commit finds the person already suspended and is refused, so it changes nothing but it does not end their sessions either. A write that must not be lost answers the second run as it answered the first, for instance by recording `meta.effectId` with the change and returning what it did.
- **`endSessions` matches claims as they stand.** `'7'` does not match `7`, and a session whose claims lack the field is not matched.

## When not to reach for this

- **The records are too many to load.** Do not load a table into a machine so a guard can look through it. Let `access` check the role, let the SQL be the only check on the row, and show the refusal when it arrives.
- **The permission is a step in a session's own workflow.** State a session machine holds, such as a completed checkout step, is checked by that machine's guard. See [shared machines](/guides/shared-machines/#events-from-the-server).
- **You only gate reading.** A page that some people may not see needs the claims and an `access` rule, and no effect at all.
