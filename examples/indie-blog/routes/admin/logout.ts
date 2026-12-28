import { defineApiRoute } from '@statorjs/stator/server'
import OwnerMachine from '../../machines/owner.ts'

export const POST = defineApiRoute({
  machines: [OwnerMachine],
  handler: async (_request, { dispatch, rotateSession }) => {
    await dispatch(OwnerMachine, { type: 'LOGOUT' })
    // The old session is deleted, and its claim with it.
    rotateSession({ clear: true })
    return { directives: [{ type: 'navigate', to: '/' }] }
  },
})
