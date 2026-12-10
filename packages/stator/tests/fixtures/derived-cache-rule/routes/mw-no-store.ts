import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'

// Reads nothing; the fixture's middleware sets `no-store` on this path.
export const GET = defineRoute({ machines: [], render: () => html`<p>private</p>` })
