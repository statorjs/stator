/**
 * Type-level tests: a request cannot read a shared machine whose `access` rule
 * may refuse its visitor until it has asked `canReach`.
 */
import type { StatorMacros } from '../src/editor.ts'
import { browserAllowed, defineMachine, events } from '../src/server/define-machine.ts'
import { defineDataRoute } from '../src/server/routing.ts'
import type { InstanceOf } from '../src/template/index.ts'
import { once } from '../src/template/once.ts'
import { read } from '../src/template/read.ts'

declare const Stator: StatorMacros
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

const Mine = defineMachine({ ...chart, name: 'Mine', lifecycle: 'session' })
const Open = defineMachine({ ...chart, name: 'Open', lifecycle: 'shared', access: () => true })
const Staff = defineMachine({
  ...chart,
  name: 'Staff',
  lifecycle: 'shared',
  access: (claims: { role: string } | undefined) => claims?.role === 'staff',
})
const Own = defineMachine({ ...chart, name: 'Own', lifecycle: 'shared' })

// A session machine and a machine open to anyone are readable at once.
export function atOnce() {
  const [mine, open] = Stator.machines([Mine, Open])
  is<typeof mine, InstanceOf<typeof Mine>>()
  is<typeof open, InstanceOf<typeof Open>>()
  read(mine, (m) => m.n)
  read(open, (o) => o.n)
  open.send({ type: 'ADD' })
}

// A machine whose rule reads the claims is not, until the page asks.
export function unasked() {
  const [staff] = Stator.machines([Staff])
  // @ts-expect-error — not asked
  read(staff, (s) => s.n)
  // @ts-expect-error — not asked
  once(staff, (s) => s.n)
  // @ts-expect-error — not asked
  staff.send({ type: 'ADD' })
  // @ts-expect-error — not asked
  void staff.n
}

// Asked at the top, the rest of the page reads it, inside a callback too.
export function askedFirst() {
  const [staff] = Stator.machines([Staff])
  if (!Stator.request.canReach(staff)) return Stator.response.redirect('/login', 303)
  is<typeof staff, InstanceOf<typeof Staff>>()
  staff.send({ type: 'ADD' })
  return [read(staff, (s) => s.n), () => read(staff, (s) => s.n)]
}

// Asked in the markup, for a page that serves visitors who may not reach it.
export function askedInPlace() {
  const [open, staff] = Stator.machines([Open, Staff])
  return [
    Stator.request.canReach(staff) && [read(open, (o) => o.n), () => read(staff, (s) => s.n)],
    // @ts-expect-error — outside the part that asked
    () => read(staff, (s) => s.n),
  ]
}

// Asked in frontmatter and kept: markup cannot name `Stator.request`, so a
// page asks there and branches on the answer.
export function askedAndKept() {
  const [staff] = Stator.machines([Staff])
  const isStaff = Stator.request.canReach(staff)
  return isStaff && [read(staff, (s) => s.n), () => read(staff, (s) => s.n)]
}

// Asking again about a machine already asked about changes nothing.
export function askedTwice() {
  const [staff, open] = Stator.machines([Staff, Open])
  if (!Stator.request.canReach(staff) || !Stator.request.canReach(open)) return
  if (Stator.request.canReach(staff)) read(staff, (s) => s.n)
  read(open, (o) => o.n)
}

// A machine with no rule is never readable, asked or not.
export function noRule() {
  const [own] = Stator.machines([Own])
  // @ts-expect-error — no access rule
  read(own, (o) => o.n)
  if (Stator.request.canReach(own)) {
    // @ts-expect-error — no access rule
    read(own, (o) => o.n)
  }
}

// A data route's machines are held the same way.
defineDataRoute({
  machines: [Open, Staff],
  handler: (request, { machines }) => {
    const open: number = machines.Open.n
    // @ts-expect-error — not asked
    void machines.Staff.n
    const staff = machines.Staff
    if (!request.canReach(staff)) return new Response(null, { status: 403 })
    return { open, notes: staff.n }
  },
})

// `claims()` in a guard is a session machine's. A shared machine has no
// session, so there it is not a function, and `sender()` is what it reads.
{
  const Events = events({ GO: browserAllowed() })
  defineMachine({
    name: 'OfASession',
    lifecycle: 'session',
    events: Events,
    context: {},
    initial: 'on',
    states: { on: { on: { GO: { when: (_c, _e, { claims }) => claims<{ a: 1 }>()?.a === 1 } } } },
  })
  defineMachine({
    name: 'Shared',
    lifecycle: 'shared',
    access: () => true,
    events: Events,
    context: {},
    initial: 'on',
    on: {
      // @ts-expect-error a shared machine's guard has no claims to call
      GO: { when: (_c, _e, { claims }) => claims() === undefined },
    },
    states: {
      on: {
        on: {
          GO: {
            when: (_c, _e, { sender }) => {
              const who = sender<{ a: 1 }>()
              return !who.system && who.claims?.a === 1
            },
          },
        },
      },
    },
  })
}
