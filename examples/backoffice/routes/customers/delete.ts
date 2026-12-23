import { defineApiRoute } from '@statorjs/stator/server'
import { deleteCustomer } from '../../lib/customers.ts'
import { PostedDelete } from '../../lib/schemas.ts'
import { attempt } from '../../lib/write.ts'
import EditorMachine from '../../machines/editor.ts'

/** Delete a customer. The id is the form's one field. */
export const POST = defineApiRoute({
  machines: [EditorMachine],
  body: PostedDelete,
  handler: async (request, { dispatch }) => {
    const asked = await dispatch(EditorMachine, { type: 'CHANGE' })
    if (!asked.committed) return { refusal: asked.refusal }

    const result = await attempt(() => deleteCustomer(request.body.id))
    if ('refusal' in result) return result

    await dispatch(EditorMachine, { type: 'WROTE', did: 'deleted', ...result.saved })
    return { directives: [{ type: 'navigate', to: '/' }] }
  },
})
