import { defineApiRoute } from '@statorjs/stator/server'
import * as v from 'valibot'
import { Email, Name, Seats, TICKETS } from '../../../lib/schemas.ts'
import DeskMachine from '../../../machines/desk.ts'

/**
 * A posted form sends text: a number arrives as its digits and a checked box
 * as `on`, and an unchecked box is not sent at all. This schema reads those
 * into the fields UPDATE takes, with the same rules and the same messages.
 */
const EditForm = v.object({
  name: Name,
  email: Email,
  seats: v.pipe(v.string(), v.transform(Number), Seats),
  ticket: v.picklist(TICKETS, 'Pick a ticket type.'),
  updates: v.pipe(
    v.optional(v.string()),
    v.transform((sent) => sent !== undefined),
  ),
})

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
    if (!committed && refusal) return Response.json({ committed: false, refusal }, { status: 422 })
    // Saved, or the row was removed while the form was open. The desk page
    // shows which.
    return { directives: [{ type: 'navigate', to: '/' }] }
  },
})
