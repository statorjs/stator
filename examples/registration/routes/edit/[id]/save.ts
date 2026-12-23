import { defineApiRoute, formBody, formBoolean, formNumber } from '@statorjs/stator/server'
import { Registration } from '../../../lib/schemas.ts'
import DeskMachine from '../../../machines/desk.ts'

/**
 * A posted form sends text: a number arrives as its digits and a checked box
 * as `on`, and an unchecked box is not sent at all. `formBody` reads those two
 * fields, and the schema UPDATE's fields are declared with checks the rest.
 */
const EditForm = formBody(Registration, { seats: formNumber(), updates: formBoolean() })

/**
 * Save an edit, then go back to the desk. The desk's guard still decides: a
 * refusal goes back as the answer to the form, which shows it beside the
 * field it names and keeps what was typed.
 */
export const POST = defineApiRoute({
  machines: [DeskMachine],
  body: EditForm,
  handler: async (request, { dispatch }) => {
    const id = String(request.params.id)
    const { committed, refusal } = await dispatch(DeskMachine, { type: 'UPDATE', id, ...request.body })
    if (!committed && refusal) return { refusal }
    // Saved, or the row was removed while the form was open. The desk page
    // shows which.
    return { directives: [{ type: 'navigate', to: '/' }] }
  },
})
