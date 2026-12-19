import { defineApiRoute } from '../../../../src/server/routing.ts'
import { number, object, string } from '../../event-schemas/lib/schema.ts'
import { calls } from '../calls.ts'

// The schema's output differs from its input: `age` arrives as a string from
// a form and leaves as a number.
const Signup = object<{ name: string; age: number }>({
  name: string,
  age: (v) => {
    const n = typeof v === 'string' ? Number(v) : v
    return number(n)
  },
})

export const POST = defineApiRoute({
  body: Signup,
  handler: async (request) => {
    calls.handler++
    const again = request.headers.get('x-read-again')
    if (again === 'json') return Response.json({ body: request.body, json: await request.json() })
    if (again === 'text') return Response.json({ text: await request.text() })
    return Response.json({ body: request.body })
  },
})
