import { defineApiRoute, formBody, formBoolean, formNumber } from '@statorjs/stator/server'
import * as v from 'valibot'
import { setActive } from '../../lib/customers.ts'
import { CustomerId } from '../../lib/schemas.ts'
import { attempt } from '../../lib/write.ts'
import EditorMachine from '../../machines/editor.ts'

/** Pause or resume a customer from its row in the list. The page is loaded
 *  again where it stands, so the search, the order and the page are kept. */
export const POST = defineApiRoute({
  machines: [EditorMachine],
  body: formBody(v.object({ id: CustomerId, active: v.boolean() }), { id: formNumber(), active: formBoolean() }),
  handler: async (request, { dispatch }) => {
    const asked = await dispatch(EditorMachine, { type: 'CHANGE' })
    if (!asked.committed) return { refusal: asked.refusal }

    const result = await attempt(() => setActive(request.body.id, request.body.active))
    if ('refusal' in result) return result
    return { directives: [{ type: 'reload' }] }
  },
})
