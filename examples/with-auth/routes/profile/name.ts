import { defineApiRoute } from '@statorjs/stator/server'
import * as v from 'valibot'
import AuthMachine from '../../machines/auth.ts'

const Name = v.object({
  name: v.pipe(
    v.string(),
    v.trim(),
    v.minLength(1, 'A display name cannot be empty.'),
    v.maxLength(40, 'A display name fits in 40 characters.'),
  ),
})

export const POST = defineApiRoute({
  machines: [AuthMachine],
  body: Name,
  handler: async (request, { dispatch }) => {
    await dispatch(AuthMachine, { type: 'SET_NAME', name: request.body.name })
    return { directives: [{ type: 'navigate', to: '/profile' }] }
  },
})
