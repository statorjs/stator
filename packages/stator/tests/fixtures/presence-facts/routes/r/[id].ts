import { defineRoute } from '../../../../../src/server/routing.ts'
import { html } from '../../../../../src/template/html.ts'

/** A live page that reads nothing: what matters is that it is open. */
export const GET = defineRoute({
  live: true,
  machines: [],
  render: () => html`<!doctype html><html><body><p>room</p></body></html>`,
})
