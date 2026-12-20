import { defineDataRoute } from '../../../../src/server/routing.ts'
import Draft from '../machines/draft.ts'

export const GET = defineDataRoute({
  machines: [Draft],
  handler: (_request, { machines }) => ({ count: machines.DraftMachine.count }),
})
