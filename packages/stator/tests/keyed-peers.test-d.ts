// A machine's peers written as a function of who it is. Checked by `tsc`,
// never run.

import {
  browserAllowed,
  defineMachine,
  events,
  type StandardSchemaV1,
  serverOnly,
} from '../src/engine/index.ts'

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
declare function is<A, B>(...ok: Equal<A, B> extends true ? [] : [never]): void

declare const Org: StandardSchemaV1<string, string>

const Plan = defineMachine({
  name: 'Plan',
  lifecycle: 'shared',
  key: Org,
  events: events({}),
  context: { seats: 0 },
  initial: 'open',
  states: { open: {} },
  selectors: { seats: (ctx) => ctx.seats },
})
const Rates = defineMachine({
  name: 'Rates',
  lifecycle: 'shared',
  events: events({}),
  context: { vat: 20 },
  initial: 'open',
  states: { open: {} },
  selectors: { vat: (ctx) => ctx.vat },
})

type Claims = { org: string }

// A session machine is its session: it has claims, and no key. The list it
// names is carried to every guard, action and selector with nothing written
// on the parameter.
defineMachine({
  name: 'Invites',
  lifecycle: 'session',
  peers: (who) => {
    is<ReturnType<typeof who.claims<Claims>>, Claims | undefined>()
    // @ts-expect-error — a session machine has no key
    who.key
    return [Plan.at(who.claims<Claims>()?.org), Rates]
  },
  events: events({ INVITE: browserAllowed() }),
  context: { sent: 0 },
  initial: 'open',
  states: {
    open: {
      on: {
        INVITE: {
          when: (_ctx, _ev, { peers }) => {
            // One instance, named by a key that may name nothing.
            is<typeof peers.Plan, { readonly seats: number } | undefined>()
            // A machine with one instance is there.
            is<typeof peers.Rates.vat, number>()
            return true
          },
          do: (ctx, _ev, { peers }) => {
            ctx.sent += peers.Plan?.seats ?? 0
          },
        },
      },
    },
  },
  selectors: {
    left: (ctx, { peers }) => (peers.Plan ? peers.Plan.seats - ctx.sent : null),
  },
})

// A machine with a key is one instance: it has its key, as its schema gives it.
defineMachine({
  name: 'Team',
  lifecycle: 'shared',
  key: Org,
  peers: (who) => {
    is<typeof who.key, string>()
    return [Plan.at(who.key)]
  },
  events: events({ JOIN: serverOnly() }),
  context: { members: 0 },
  initial: 'open',
  states: {
    open: {
      on: {
        JOIN: { when: (ctx, _ev, { peers }) => ctx.members < (peers.Plan?.seats ?? 0) },
      },
    },
  },
  selectors: { full: (ctx, { peers }) => ctx.members >= (peers.Plan?.seats ?? 0) },
})

// The list form is as it was.
defineMachine({
  name: 'Till',
  lifecycle: 'session',
  peers: [Rates],
  events: events({ RING: browserAllowed() }),
  context: { total: 0 },
  initial: 'open',
  states: {
    open: {
      on: {
        RING: (ctx, _ev, { peers }) => {
          ctx.total += peers.Rates.vat
        },
      },
    },
  },
  selectors: {},
})

// A machine with no events still handles none.
defineMachine({
  name: 'Still',
  lifecycle: 'session',
  context: {},
  initial: 'open',
  // @ts-expect-error — GO is in no events() map
  states: { open: { on: { GO: () => {} } } },
  selectors: {},
})
