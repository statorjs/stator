// Type-level tests for a command route's `body` schema: `request.body` is the
// schema's output when a schema is declared, and is not there when none is.
// Checked by `tsc --noEmit`.
import type { StandardSchemaV1 } from '../src/engine/index.ts'
import { type CommandRequest, defineApiRoute, type RouteRequest } from '../src/server/index.ts'

declare const Signup: StandardSchemaV1<{ name: string; age: string }, { name: string; age: number }>

defineApiRoute({
  body: Signup,
  handler: (request) => {
    // The output, not the input: `age` is a number here.
    const age: number = request.body.age
    const name: string = request.body.name
    // @ts-expect-error a field the schema does not produce
    request.body.missing
    // The rest of the request is as it was.
    const id: string | undefined = request.params.id
    return Response.json({ age, name, id })
  },
})

defineApiRoute({
  handler: (request) => {
    // @ts-expect-error no schema, no body
    request.body
    const plain: RouteRequest = request
    return Response.json({ url: plain.url })
  },
})

// A handler written apart from its route names the request type.
const handle = (request: CommandRequest<{ name: string; age: number }>) =>
  Response.json({ name: request.body.name })
defineApiRoute({ body: Signup, handler: handle })

const wrong = (request: CommandRequest<{ other: boolean }>) => Response.json(request.body)
// @ts-expect-error a handler that expects another body
defineApiRoute({ body: Signup, handler: wrong })
