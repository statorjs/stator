import type { StandardSchemaV1 } from '../../../../src/engine/index.ts'
import { defineApiRoute } from '../../../../src/server/routing.ts'

// Passes whatever it is given, so a test can see what a form became.
const Anything: StandardSchemaV1<unknown, Record<string, unknown>> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (value) => ({ value: value as Record<string, unknown> }),
  },
}

export const POST = defineApiRoute({
  maxBodyBytes: 64,
  body: Anything,
  handler: (request) => Response.json({ body: request.body }),
})
