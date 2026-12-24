import * as v from 'valibot'
import { defineApiRoute } from '../../../../src/server/routing.ts'

// A plain schema, with no form readers: a radio group with nothing picked
// sends no `ticket` at all.
export const POST = defineApiRoute({
  body: v.object({
    name: v.string('A name is text.'),
    ticket: v.picklist(['general', 'vip'], 'Pick a ticket type.'),
  }),
  handler: (request) => Response.json({ body: request.body }),
})
