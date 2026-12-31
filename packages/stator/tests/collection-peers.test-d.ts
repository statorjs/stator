// Type-level tests for a collection in `peers`. Checked by `tsc --noEmit`.
import { collection } from '../src/collection/index.ts'
import { browserAllowed, defineMachine, events } from '../src/server/define-machine.ts'
import { payload } from './helpers/payload.ts'

type Robot = { fault: boolean }

const robots = collection<Robot, 'robots-peer-types'>({ name: 'robots-peer-types' })
const unnamed = collection<Robot>({ name: 'robots-peer-unnamed' })

// @ts-expect-error the name's type and the name must agree
collection<Robot, 'a'>({ name: 'b' })

const Other = defineMachine({
  name: 'OtherPeerTypes',
  lifecycle: 'shared',
  access: () => true,
  context: { n: 0 },
  initial: 'on',
  states: { on: {} },
  selectors: { n: (c) => c.n },
})

defineMachine({
  name: 'AlertsPeerTypes',
  lifecycle: 'shared',
  access: () => true,
  peers: [robots, Other],
  events: events({ CHECK: browserAllowed(payload<{ id: string }>()) }),
  context: {},
  initial: 'on',
  states: {
    on: {
      on: {
        CHECK: {
          when: (_c, e, { peers }) => {
            const robot: Robot | undefined = peers['robots-peer-types'].get(e.id)
            const keys: string[] = peers['robots-peer-types'].keys()
            const ready: boolean = peers['robots-peer-types'].ready
            const n: number = peers.OtherPeerTypes.n
            // @ts-expect-error the view does not write
            peers['robots-peer-types'].set(e.id, { fault: true })
            return robot?.fault === true && keys.length > n && ready
          },
        },
      },
    },
  },
  selectors: {
    stale: (_c, { peers }) => peers['robots-peer-types'].stale,
  },
})

defineMachine({
  name: 'UnnamedPeerTypes',
  lifecycle: 'shared',
  access: () => true,
  // @ts-expect-error a collection in peers needs its name as a type
  peers: [unnamed],
  context: {},
  initial: 'on',
  states: { on: {} },
})
