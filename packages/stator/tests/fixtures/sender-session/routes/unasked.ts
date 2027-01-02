import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'

/** A page that does not say it reads who is looking. */
export const GET = defineRoute({
  render: (_ctx, request) => html`<p>${request.session === undefined ? 'nobody' : 'someone'}</p>`,
})
