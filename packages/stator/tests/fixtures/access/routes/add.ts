import { defineApiRoute } from '../../../../src/server/routing.ts'
import { system } from '../../../../src/server/shared-dispatch.ts'
import Staff from '../machines/staff.ts'

// `?as=system` sends with the app's own authority, and otherwise the event
// is sent for the person whose request it is.
export const POST = defineApiRoute({
  machines: [Staff],
  handler: async (request, { dispatch }) => {
    const asSystem = new URL(request.url).searchParams.get('as') === 'system'
    const result = await dispatch(Staff, { type: 'ADD' }, asSystem ? { as: system } : undefined)
    return Response.json({ committed: result.committed })
  },
})
