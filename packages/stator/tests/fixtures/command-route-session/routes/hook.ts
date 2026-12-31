import { defineApiRoute, system } from '../../../../src/server/index.ts'
import Ledger from '../machines/ledger.ts'

// As a webhook does: the app's own authority, and nobody's session.
export const POST = defineApiRoute({
  handler: async (_request, { dispatch }) => {
    const { committed } = await dispatch(Ledger, { type: 'HOOKED' }, { as: system })
    return new Response(committed ? 'ok' : 'no', { status: 200 })
  },
})
