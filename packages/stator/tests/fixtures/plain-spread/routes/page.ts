import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'
import Copy from '../machines/copy.ts'

const page = defineRoute({
  machines: [Copy],
  render: (ctx) =>
    html`<p>seen ${(ctx as never as { CopyMachine: { seen: number } }).CopyMachine.seen}</p>`,
})

// Copied into a plain object, as an app might to change one field.
export const GET = { ...page, live: false }
