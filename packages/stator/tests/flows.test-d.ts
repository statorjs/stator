// A flow's types: what it hears, what it is handed, and what it may name.
// Checked by `tsc`, never run.

import { defineFlow, endSessions, to } from '../src/engine/flow.ts'
import {
  defineMachine,
  events,
  type SessionRef,
  type StandardSchemaV1,
  serverOnly,
} from '../src/engine/index.ts'

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
declare function is<A, B>(...ok: Equal<A, B> extends true ? [] : [never]): void

declare const Org: StandardSchemaV1<string, string>

const Cart = defineMachine({
  name: 'Cart',
  lifecycle: 'session',
  events: events({ CLEAR: serverOnly() }),
  emits: { CHANGED: { payload: (ctx) => ({ count: ctx.count }) }, EMPTIED: null },
  context: { count: 0 },
  initial: 'open',
  states: { open: {} },
  selectors: { count: (ctx) => ctx.count },
})
const Audit = defineMachine({
  name: 'Audit',
  lifecycle: 'shared',
  key: Org,
  events: events({ NOTED: serverOnly<{ what: string }>() }),
  emits: ['NOTED'],
  context: { notes: [] as string[] },
  initial: 'open',
  states: { open: {} },
  selectors: { notes: (ctx) => ctx.notes },
})

type Claims = { org: string }

defineFlow({
  from: Cart,
  event: 'CHANGED',
  peers: (who) => {
    // A session machine announces under no key.
    is<typeof who.key, undefined>()
    is<typeof who.session, SessionRef | undefined>()
    return [Cart, Audit.at(who.claims<Claims>()?.org)]
  },
  when: (cart, { peers }) => {
    // The fact is what the machine's `emits` says it carries.
    is<typeof cart, { count: number }>()
    is<typeof peers.Cart.count, number>()
    // A peer with a key may name nothing.
    is<typeof peers.Audit, { readonly notes: string[] } | undefined>()
    return peers.Audit
  },
  send: (_cart, _helpers, audit) => {
    // What `when` found is handed on, and is there.
    is<typeof audit, { readonly notes: string[] }>()
    return to(Cart, { type: 'CLEAR' })
  },
})

defineFlow({
  from: Audit,
  event: 'NOTED',
  send: (noted, { who }) => {
    // An instance announces under its own key, which is there for certain.
    is<typeof who.key, string>()
    is<typeof noted, Record<never, never>>()
    return [
      to(Audit.at(who.key), { type: 'NOTED', what: 'again' }),
      // @ts-expect-error — a key that may be absent names nothing to send to
      to(Audit.at(who.claims<Claims>()?.org), { type: 'NOTED', what: 'x' }),
      // @ts-expect-error — a machine with a key is named by one of its instances
      to(Audit, { type: 'NOTED', what: 'x' }),
      // @ts-expect-error — the target declares no such event
      to(Cart, { type: 'NOPE' }),
    ]
  },
})

// @ts-expect-error — the machine does not announce it
defineFlow({ from: Cart, event: 'NOPE', send: () => undefined })

// Several facts handled alike, and nothing to send.
defineFlow({ from: Cart, event: ['CHANGED', 'EMPTIED'], send: () => null })

// A rule for which sessions to end is checked against the claims it names.
interface StaffClaims {
  staffId: number
  org?: string
  roles: string[]
}
declare const label: string
endSessions<StaffClaims>({ staffId: 7 })
endSessions<StaffClaims>({ staffId: 7, org: 'acme' })
// @ts-expect-error — a string where the claim is a number
endSessions<StaffClaims>({ staffId: label })
// @ts-expect-error — a field the claims have not
endSessions<StaffClaims>({ staffID: 7 })
// @ts-expect-error — a list is not matched on
endSessions<StaffClaims>({ roles: ['admin'] })
// @ts-expect-error — a function is not a match
endSessions<StaffClaims>((claims) => claims.staffId === 7)
// @ts-expect-error — the claims type has to be named
endSessions({ staffId: 7 })
