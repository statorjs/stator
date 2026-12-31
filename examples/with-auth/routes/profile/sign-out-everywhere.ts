import { defineApiRoute } from '@statorjs/stator/server'
import AuthMachine from '../../machines/auth.ts'

/**
 * Sign out everywhere: the route only tells the member's own AuthMachine.
 * It names no user and no session. The machine says whose sessions end, and
 * a flow ends them, this one included once the response is on its way.
 */
export const POST = defineApiRoute({
  machines: [AuthMachine],
  handler: async (_request, { dispatch }) => {
    await dispatch(AuthMachine, { type: 'SIGN_OUT_EVERYWHERE' })
    return { directives: [{ type: 'navigate', to: '/login' }] }
  },
})
