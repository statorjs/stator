---
title: Authorization with a database
description: "A guard is synchronous and a database is not. Put the role in the session's claims, load the records a guard checks, and let the write itself carry the final condition."
sidebar:
  order: 1.5
---

A guard is synchronous. It cannot `await` a query, and most databases answer no other way. A framework that reads the current user from the database on every request has no such limit, so the first permission check you port looks impossible: the role is in a table and the guard cannot read it.

Three tools answer it, and one small app uses all of them:

- **Claims hold what a guard reads about the sender.** The sign-in route awaits the database and copies the role into the session's claims. A guard reads it through `sender()`.
- **`load` holds what a guard reads about the records.** A [machine with a key](/guides/shared-machines/#an-instance-per-key) per organization loads its members before any guard runs.
- **The effect's write is the authoritative check.** The guard is the fast path. The SQL carries the condition again, writes the audit row in the same transaction, and answers with a `serverOnly` event.

The app is a back office where an admin suspends a staff member. That action takes the target's id from the event, which looks like it breaks the rule that identity never comes from a payload. It does not, and the guard below shows why. The blocks leave out imports and some comments.


The [`backoffice` example](https://github.com/statorjs/stator/tree/main/examples/backoffice) runs all three against Postgres, for suspending a staff member and for every change to a customer.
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

## Load what the guard checks

The organization's machine holds its members. `load` reads them before the first page or event reaches an instance, so a guard finds them in the context:

```ts
// machines/org-staff.ts
const OrgStaffEvents = events({
  /** Suspend one person. The id is the target's, never the sender's. */
  SUSPEND: browserAllowed(v.object({ id: v.pipe(v.number(), v.integer()) })),
  // What the database said, for the admin who asked.
  SUSPENDED: serverOnly<{ by: number; id: number }>(),
  SUSPEND_REFUSED: serverOnly<{ by: number; id: number }>(),
})
type OrgStaffEvent = typeof OrgStaffEvents

export default defineMachine({
  name: 'OrgStaff',
  lifecycle: 'shared',
  key: OrgId,
  access: (claims: Claims | undefined, key: string) => claims?.org === key,
  events: OrgStaffEvents,
  refusals: {} as 'forbidden' | 'not-a-member',
  emits: {
    MEMBER_SUSPENDED: { payload: (_ctx, ev: { id: number }) => ({ staffId: ev.id }) },
  },
  // The key is the organization. One with nobody in it does not exist.
  load: async (org) => {
    const members = await orgMembers(org)
    return members.length > 0 ? { context: { members } } : undefined
  },
  context: {
    members: [] as Member[],
    /** A suspension under way or refused, by the admin who sent it. */
    writes: {} as Record<number, Write>,
  },
  // …
})
```

- `access` is given the key, so a session reaches its own organization's instance and no other. An admin of one organization who sends `SUSPEND` to another's instance gets a `403` and the machine never sees the event.
- `load` answers `undefined` for an organization with no staff, so a made-up key starts nothing.
- `SUSPENDED` and `SUSPEND_REFUSED` say what the database did. **They must be `serverOnly`.** A browser that could send `SUSPENDED` could end a colleague's sessions by typing it. Marked this way, the post is refused with a `403`.

The page names the instance from the claims, never from the URL:

```astro
const [staff] = Stator.machines((request) => [OrgStaff.at(request.claims()?.org)])
if (!Stator.request.canReach(staff)) return Stator.response.redirect('/login', 303)
```

## The guard: who asks, and who is named

```ts
// machines/org-staff.ts
SUSPEND: {
  when: (ctx, ev, { sender, refuse }) => {
    // Who is asking comes from the session, through `sender()`.
    const who = sender()
    if (who.system || who.claims?.role !== 'admin') return refuse('forbidden')
    if (ev.id === who.claims.staffId) return refuse('forbidden')
    // Who is named comes from the event, so it is checked against
    // what this organization's instance loaded.
    const target = ctx.members.find((m) => m.id === ev.id)
    if (!target) return refuse('not-a-member')
    return !target.suspended && ctx.writes[who.claims.staffId]?.status !== 'working'
  },
  do: (ctx, ev, { sender }) => {
    const who = sender()
    if (who.system || !who.claims) return
    ctx.writes[who.claims.staffId] = { on: ev.id, status: 'working' }
  },
  effect: async (_ctx, ev, meta): Promise<OrgStaffEvent | null> => {
    const who = meta.sender()
    if (who.system || !who.claims) return null
    const by = who.claims.staffId
    try {
      const result = await suspendMember(meta.key, by, ev.id)
      return { type: result.ok ? 'SUSPENDED' : 'SUSPEND_REFUSED', by, id: ev.id }
    } catch {
      return { type: 'SUSPEND_REFUSED', by, id: ev.id }
    }
  },
},
```

The rule is that an event never says who its sender is. It may say who it is about. The two are kept apart here:

- **The actor comes from [`sender()`](/reference/machine/#reading-who-sent-the-event).** The role is the session's claim, and the admin's id for the audit row is `who.claims.staffId`. The event has no field for either.
- **The target comes from the event, and is treated as untrusted.** It is an id a browser typed. The guard accepts it only when it names a member this instance loaded, and the instance is the sender's own organization because `access` said so. An id from another organization is refused with `not-a-member`.

:::danger[An id in an event is a claim about a record, never proof of anything]
Every event that names somebody else needs both halves: a check on `sender()` for who may act, and a check against the machine's own context for whom they may act on. Leave out the second and any admin can suspend anyone in any organization by changing a number. Leave out the first and any member can. `browserAllowed` and `access` supply neither.
:::

The action marks that admin's write as `working`. That commit is the answer to the admin's click, so the page shows the pending state in the response, before the database has been asked. The row reads it with a selector that takes the viewer's id:

```astro
{match(read(staff, (s) => s.write(me, id)), {
  none: () => <></>,
  working: () => <span role="status">Suspending…</span>,
  refused: () => <span role="alert">The database refused. Sign in again and retry.</span>,
})}
```

## The effect: the write carries the condition

The guard read a copy of the role and a copy of the member list. The write asks the table:

```ts
// lib/staff.ts
export function suspendMember(org: string, by: number, id: number): Promise<SuspendResult> {
  return transaction(async (tx) => {
    const { rows } = await tx.sql<{ id: number }>`
      update staff set suspended = true
      where id = ${id} and org = ${org} and not suspended
        and exists (
          select 1 from staff
          where id = ${by} and org = ${org} and role = 'admin' and not suspended
        )
      returning id`
    if (!rows[0]) return { ok: false }
    await tx.sql`
      insert into audit (org, actor, action, target)
      values (${org}, ${by}, 'suspended', ${id})`
    return { ok: true }
  })
}
```

- `org` is `meta.key`, the instance's own key. `by` is from `meta.sender()`. Only `id` came from the event, and the `where` clause pins it to the organization.
- The `exists` clause asks whether the actor is an admin today. An admin who was demoted an hour ago still holds a session that says `admin`. The guard lets that event start. The update matches no row, the effect answers `SUSPEND_REFUSED`, and nothing is written.
- The audit row is inserted in the same transaction. **The audit trail belongs in the database, written by the effect.** A machine's state is working state and is discarded when its code changes, as [Where data lives](/recipes/where-data-lives/) explains.

## The answer, and the fact

```ts
// machines/org-staff.ts
SUSPENDED: {
  do: (ctx, ev) => {
    const member = ctx.members.find((m) => m.id === ev.id)
    if (member) member.suspended = true
    delete ctx.writes[ev.by]
  },
  // Announced here, once the row is written, and not on SUSPEND.
  emit: 'MEMBER_SUSPENDED',
},
SUSPEND_REFUSED: (ctx, ev) => {
  ctx.writes[ev.by] = { on: ev.id, status: 'refused' }
},
```

The completion updates the machine's copy, clears the pending mark and announces a fact. A [flow](/guides/flows/) hears it and ends the suspended person's sessions:

```ts
// flows/staff.ts
import { defineFlow, endSessions } from '@statorjs/stator/server'
import OrgStaff from '../machines/org-staff.ts'

export const endSuspended = defineFlow({
  from: OrgStaff,
  event: 'MEMBER_SUSPENDED',
  send: (gone, { who }) => endSessions({ staffId: gone.staffId, org: who.key }),
})
```

**The fact is emitted on `SUSPENDED`, the effect's answer, and never on `SUSPEND`.** A fact on `SUSPEND` would end sessions on the strength of stale claims, for a write the database may refuse. On `SUSPENDED` the sessions end because a row changed.

`endSessions` ends every session whose claims match: each browser the person left signed in. Their next request is an anonymous visitor's. The admin's session is untouched. `org: who.key` is the announcing instance's own key, so the match cannot leave the organization. [Ending another session](/reference/server/#ending-another-session) has the rules.

This is the fix for stale claims in general. A changed role is the same shape: the write succeeds, the machine announces it, and a flow ends that person's sessions so they sign in again with fresh claims.

## What to watch for

- **Sign-in must refuse a suspended account.** Ending sessions does nothing if the person can sign straight back in. Here `authenticate` selects `where email = … and not suspended`.
- **Every write to what the claims copy needs its fact and its flow.** A script or an admin tool that changes a role in the table directly leaves sessions with the old claims. The SQL condition still stops their writes. It does not stop what they can read.
- **A guard that passes is not a write that happened.** Show the `refused` state. A refusal from the write usually means the sender's own claims are stale.
- **The member list is a copy too.** `load` reads it when an instance is first reached. Anything else that adds or removes staff must send this machine a `serverOnly` event, or the guard refuses a person hired a minute ago.
- **A transition effect runs at most once and is not durable.** If the process stops mid-write, the transaction rolls back or commits whole, and the pending mark is gone with the instance. `load` reads the truth back.
- **`endSessions` matches claims as they stand.** `'7'` does not match `7`, and a session whose claims lack the field is not matched.

## When not to reach for this

- **The records are too many to load.** Do not load a table into a machine so a guard can look through it. Let the guard check the role, let the SQL be the only check on the row, and show the refusal when it arrives.
- **The permission is a step in a session's own workflow.** State a session machine holds, such as a completed checkout step, is checked by that machine's guard. See [shared machines](/guides/shared-machines/#events-from-the-server).
- **You only gate reading.** A page that some people may not see needs the claims and an `access` rule, and no effect at all.
