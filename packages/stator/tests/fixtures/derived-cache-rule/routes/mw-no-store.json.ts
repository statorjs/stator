import { defineDataRoute } from '../../../../src/server/routing.ts'

// Reads nothing; the fixture's middleware sets `no-store` on this path.
export const GET = defineDataRoute({ handler: () => ({ private: true }) })
