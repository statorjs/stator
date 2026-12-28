import { defineDataRoute } from '../../../../src/server/routing.ts'
import Staff from '../machines/staff.ts'

export const GET = defineDataRoute({
  machines: [Staff],
  handler: (_request, { machines }: any) => ({ notes: machines.StaffMachine.notes }),
})
