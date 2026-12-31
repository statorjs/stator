import type { Sender } from '../../../../src/engine/index.ts'
import { browserAllowed, defineMachine, events } from '../../../../src/server/define-machine.ts'
import { payload } from '../../../helpers/payload.ts'

type Staff = { role: 'admin' | 'viewer' }
type Ctx = { by: string }

// A second shared machine, one subscription further from whoever sent the first
// event. It records who it is told sent the hall's news.
export default defineMachine({
  name: 'ArchiveMachine',
  lifecycle: 'shared',
  access: () => true,
  events: events({ NOTE: browserAllowed(payload<{ name: string }>()) }),
  context: { by: '' } as Ctx,
  initial: 'open',
  states: {
    open: {
      on: {
        NOTE: (['system', 'admin'] as const).map((label) => ({
          when: (_ctx: Ctx, _ev: unknown, { sender }: { sender: <T>() => Sender<T> }) => {
            const who = sender<Staff>()
            return (who.system ? 'system' : who.claims?.role) === label
          },
          do: (ctx: Ctx) => {
            ctx.by = label
          },
        })),
      },
    },
  },
  selectors: { by: (ctx) => ctx.by },
})
