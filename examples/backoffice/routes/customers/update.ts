import { defineApiRoute, formBody, formBoolean, formNumber } from '@statorjs/stator/server'
import { updateCustomer } from '../../lib/customers.ts'
import { CustomerEdit } from '../../lib/schemas.ts'
import { attempt } from '../../lib/write.ts'
import EditorMachine from '../../machines/editor.ts'

/**
 * Save an edit to a customer. Refused in the form for the same three reasons
 * as a new customer, and for a fourth: the row was deleted while the form was
 * open.
 */
export const POST = defineApiRoute({
  machines: [EditorMachine],
  body: formBody(CustomerEdit, { id: formNumber(), seats: formNumber(), active: formBoolean() }),
  handler: async (request, { dispatch }) => {
    const asked = await dispatch(EditorMachine, { type: 'CHANGE' })
    if (!asked.committed) return { refusal: asked.refusal }

    const { id, ...fields } = request.body
    const result = await attempt(() => updateCustomer(id, fields))
    if ('refusal' in result) return result

    await dispatch(EditorMachine, { type: 'WROTE', did: 'updated', ...result.saved })
    return { directives: [{ type: 'navigate', to: '/' }] }
  },
})
