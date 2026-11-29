import { defineDataRoute } from '../../../../src/server/routing.ts'
import Copy from '../machines/copy.ts'

const data = defineDataRoute({
  machines: [Copy],
  handler: (_request, { machines }) => ({ seen: machines.CopyMachine.seen }),
})

export const GET = { ...data }
