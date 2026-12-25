import type { Sender } from '../../../../src/engine/index.ts'
import { defineMachine } from '../../../../src/server/define-machine.ts'
import Hall from './hall.ts'

type Staff = { role: 'admin' | 'viewer' }
type Ctx = { by: string }

// A second app machine, one subscription further from whoever sent the first
// event. It records who it is told sent the hall's news.
export default defineMachine({
  name: 'ArchiveMachine',
  lifecycle: 'app',
  events: {} as { type: 'NOTE'; name: string },
  subscribes: [{ from: Hall, event: 'renamed', dispatch: 'NOTE' }],
  context: { by: '' } as Ctx,
  initial: 'open',
  states: {
    open: {
      on: {
        NOTE: (['server', 'admin'] as const).map((label) => ({
          when: (_ctx: Ctx, _ev: unknown, { sender }: { sender: <T>() => Sender<T> }) => {
            const who = sender<Staff>()
            return (who.server ? 'server' : who.claims?.role) === label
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
