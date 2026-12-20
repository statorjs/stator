import { defineDataRoute } from '../../../../src/server/routing.ts'
import Countdown from '../machines/session-countdown.ts'

export const GET = defineDataRoute({
  machines: [Countdown],
  handler: (_request, { machines }) => ({ status: machines.SessionCountdownMachine.status }),
})
