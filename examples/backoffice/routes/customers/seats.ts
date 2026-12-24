import { defineApiRoute, formBody, formNumber } from '@statorjs/stator/server'
import * as v from 'valibot'
import { adjustSeats } from '../../lib/customers.ts'
import { CustomerId, MAX_SEATS } from '../../lib/schemas.ts'
import { attempt } from '../../lib/write.ts'
import EditorMachine from '../../machines/editor.ts'

/** Add or remove one seat from a row. The button that was pressed is the
 *  `by` field: a form's submit button sends its name and value. */
export const POST = defineApiRoute({
  machines: [EditorMachine],
  body: formBody(v.object({ id: CustomerId, by: v.picklist([1, -1]) }), { id: formNumber(), by: formNumber() }),
  handler: async (request, { dispatch }) => {
    const asked = await dispatch(EditorMachine, { type: 'CHANGE' })
    if (!asked.committed) return { refusal: asked.refusal }

    const result = await attempt(() => adjustSeats(request.body.id, request.body.by, MAX_SEATS))
    if ('refusal' in result) return result
    return { directives: [{ type: 'reload' }] }
  },
})
