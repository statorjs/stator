/**
 * Type-level tests: a machine with a key is named by one of its instances.
 */
import { dispatch as clientDispatch } from '../src/client/dispatch.ts'
import type { NameAnInstance, StatorMacros } from '../src/editor.ts'
import {
  browserAllowed,
  defineMachine,
  events,
  type StandardSchemaV1,
  serverOnly,
} from '../src/engine/index.ts'
import type { StatorApp } from '../src/server/index.ts'
import { defineApiRoute } from '../src/server/routing.ts'
import type { InstanceOf } from '../src/template/index.ts'
import { read } from '../src/template/read.ts'

declare const Stator: StatorMacros
declare const app: StatorApp
declare const OrgId: StandardSchemaV1<string, string>
declare const DocId: StandardSchemaV1<string | number, number>
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
declare function is<A, B>(...ok: Equal<A, B> extends true ? [] : [never]): void

const chart = {
  events: events({ ADD: browserAllowed() }),
  context: { n: 0 },
  initial: 'idle' as const,
  states: { idle: { on: { ADD: () => {} } } },
  selectors: { n: (ctx: { n: number }) => ctx.n },
}

const Orders = defineMachine({
  ...chart,
  name: 'Orders',
  lifecycle: 'shared',
  key: OrgId,
  access: (claims: { org: string } | undefined, key: string) => claims?.org === key,
})
const Docs = defineMachine({ ...chart, name: 'Docs', lifecycle: 'shared', key: DocId })
const Single = defineMachine({ ...chart, name: 'Single', lifecycle: 'shared', access: () => true })

// `at` takes what the key's schema takes, and only a machine with a key has it.
Orders.at('acme')
Docs.at('42')
Docs.at(42)
// @ts-expect-error — an org id is a string
Orders.at(42)
// @ts-expect-error — no key, so no instances to name
Single.at('x')
// The instance keeps whether it was given a key for certain.
is<ReturnType<typeof Orders.at>['key'], string | null | undefined>()
const maybe = undefined as string | undefined
is<ReturnType<typeof Orders.at<typeof maybe>>['key'], string | undefined>()
// With no key to give, it still names the machine, and nothing is reachable.
Orders.at(undefined)
Orders.at(null)

// The key reaches `access` and an effect's `meta` typed as the schema gives it.
declare const Branded: StandardSchemaV1<string, string & { readonly __brand: 'OrgId' }>
type OrgIdOut = string & { readonly __brand: 'OrgId' }
defineMachine({
  name: 'Typed',
  lifecycle: 'shared',
  key: Branded,
  // The rule's `key` is written out, and must be what the schema gives.
  access: (claims: { org: OrgIdOut } | undefined, key: OrgIdOut) => claims?.org === key,
  events: events({ LOADED: serverOnly(), SAVE: browserAllowed() }),
  context: { n: 0 },
  initial: 'loading',
  states: {
    loading: {
      entry: async (_ctx, meta) => {
        is<typeof meta.key, OrgIdOut>()
        return { type: 'LOADED' as const }
      },
      on: { LOADED: { to: 'ready' } },
    },
    ready: {
      on: {
        SAVE: {
          effect: async (_ctx, _ev, meta) => {
            is<typeof meta.key, OrgIdOut>()
            return null
          },
        },
      },
    },
  },
})
defineMachine({
  name: 'NumberKeyed',
  lifecycle: 'shared',
  key: DocId,
  // @ts-expect-error — the key is a number, as the schema gives it
  access: (_claims: unknown, key: string) => key === 'x',
  events: events({}),
  context: {},
  initial: 'a',
  states: { a: {} },
})
// A machine with one instance has no key in its effects.
defineMachine({
  name: 'NoKey',
  lifecycle: 'shared',
  events: events({ DONE: serverOnly() }),
  context: {},
  initial: 'a',
  states: {
    a: {
      entry: async (_ctx, meta) => {
        // @ts-expect-error — no key
        void meta.key
        return null
      },
    },
  },
})

// Server code sends to an instance, and not to the machine as a whole.
export async function sends() {
  await app.dispatch(Orders.at('acme'), { type: 'ADD' })
  await app.dispatch(Single, { type: 'ADD' })
  // @ts-expect-error — a machine with a key is named by an instance
  await app.dispatch(Orders, { type: 'ADD' })
  // @ts-expect-error — not an event of Orders
  await app.dispatch(Orders.at('acme'), { type: 'NOPE' })
}

defineApiRoute({
  machines: [],
  handler: async (_request, { dispatch }) => {
    await dispatch(Orders.at('acme'), { type: 'ADD' })
    // @ts-expect-error — a machine with a key is named by an instance
    await dispatch(Orders, { type: 'ADD' })
    return { directives: [] }
  },
})

// A page names an instance, and asks before it reads one whose rule may refuse.
export function page() {
  const [orders, single] = Stator.machines((request) => [Orders.at(request.params.org), Single])
  is<typeof single, InstanceOf<typeof Single>>()
  // @ts-expect-error — not asked
  read(orders, (o) => o.n)
  if (!Stator.request.canReach(orders)) return
  is<typeof orders, InstanceOf<typeof Orders>>()
  return read(orders, (o) => o.n)
}

// Named without a key, it is not a machine a page can read.
export function unnamed() {
  const [orders] = Stator.machines([Orders])
  is<typeof orders, NameAnInstance>()
  // @ts-expect-error — name an instance
  read(orders, (o) => o.n)
}

// An island sends to an instance, and not to the machine without a key.
export async function island() {
  await clientDispatch(Orders.at('acme'), { type: 'ADD' })
  // @ts-expect-error — a machine with a key is named by an instance
  await clientDispatch(Orders, { type: 'ADD' })
  await clientDispatch(Single, { type: 'ADD' })
}
