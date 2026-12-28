import { defineDataRoute } from '@statorjs/stator/server'
import Tally from '../machines/tally.ts'

// Dev-parity fixture: a data GET route served through the Vite loader.
export const GET = defineDataRoute({
  machines: [Tally],
  handler: (_request, { machines }: any) => ({
    total: machines.TallyMachine.total,
  }),
})
