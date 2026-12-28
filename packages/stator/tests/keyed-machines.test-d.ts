/**
 * Type-level tests: a machine with a key is named by one of its instances.
 */
import type { NameAnInstance, StatorMacros } from '../src/editor.ts'
import {
  defineMachine,
  events,
  type InstanceKey,
  type StandardSchemaV1,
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
  events: events({ ADD: null }),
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
is<ReturnType<typeof Orders.at>['key'], InstanceKey>()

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
  const [orders, single] = Stator.machines([Orders.at('acme'), Single])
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
