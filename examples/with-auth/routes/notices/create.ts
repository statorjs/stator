import { defineApiRoute, formBody, formBoolean } from '@statorjs/stator/server'
import * as v from 'valibot'
import AuthMachine from '../../machines/auth.ts'

/** What a notice is. */
const Notice = v.object({
  title: v.pipe(
    v.string(),
    v.trim(),
    v.minLength(1, 'A notice needs a title.'),
    v.maxLength(80, 'A title fits in 80 characters.'),
  ),
  body: v.pipe(v.string(), v.maxLength(500, 'A notice fits in 500 characters.')),
  membersOnly: v.boolean(),
})

/** Posting: the form carries the CONTENT; the IDENTITY is stamped by
 *  AuthMachine's emit payload from its own context. This handler never
 *  sees or forwards a user id. The answer sends the page back to the wall,
 *  which loads it again with the notice on it and an empty form. */
export const POST = defineApiRoute({
  machines: [AuthMachine],
  // A form sends a checkbox only when it is checked, so `formBody` reads it.
  body: formBody(Notice, { membersOnly: formBoolean() }),
  handler: async (request, { dispatch }) => {
    const { title, body, membersOnly } = request.body
    await dispatch(AuthMachine, { type: 'POST_NOTICE', title, body, membersOnly })
    return { directives: [{ type: 'navigate', to: '/' }] }
  },
})
