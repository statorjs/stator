import { defineApiRoute } from '@statorjs/stator/server'
import StaffMachine from '../../machines/staff.ts'

/** Sign out: the session's state is deleted with its claims, and the browser
 *  carries on with a fresh anonymous session. */
export const POST = defineApiRoute({
  machines: [StaffMachine],
  handler: async (_request, { dispatch, rotateSession }) => {
    await dispatch(StaffMachine, { type: 'SIGN_OUT' })
    rotateSession({ clear: true })
    return { directives: [{ type: 'navigate', to: '/login' }] }
  },
})
