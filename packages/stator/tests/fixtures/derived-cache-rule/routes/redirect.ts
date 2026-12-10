import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'

export const GET = defineRoute({
  machines: [],
  render: ({ response }) => {
    response.status = 302
    response.headers.set('Location', '/plain')
    return html`<p>moved</p>`
  },
})
