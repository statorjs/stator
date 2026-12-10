import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'

export const GET = defineRoute({
  machines: [],
  render: ({ response }) => {
    response.headers.set('Cache-Control', 'public, max-age=5')
    return html`<p>hand-set</p>`
  },
})
