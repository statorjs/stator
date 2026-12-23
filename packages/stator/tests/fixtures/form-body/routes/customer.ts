import * as v from 'valibot'
import { formBody, formBoolean, formList, formNumber } from '../../../../src/server/form-body.ts'
import { defineApiRoute } from '../../../../src/server/routing.ts'

// One schema with its natural types. A machine event or a JSON caller would
// use it as it stands.
const Customer = v.object({
  name: v.string(),
  seats: v.pipe(v.number('Seats is a number.'), v.integer(), v.minValue(1)),
  discount: v.optional(v.number()),
  active: v.boolean('Active is yes or no.'),
  tags: v.array(v.picklist(['new', 'vip', 'trial'])),
})

export const POST = defineApiRoute({
  body: formBody(Customer, {
    seats: formNumber(),
    discount: formNumber(),
    active: formBoolean(),
    tags: formList(),
  }),
  handler: (request) => Response.json({ body: request.body }),
})
