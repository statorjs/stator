import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'
import LoaderMachine from '../machines/loader.ts'

// The loader's page with a live connection, which can be what loads the
// machine first when the session is new to this server.
export const GET = defineRoute({
  machines: [LoaderMachine],
  live: true,
  render: () => html`<!doctype html><html><body><h1>Loader</h1></body></html>`,
})
