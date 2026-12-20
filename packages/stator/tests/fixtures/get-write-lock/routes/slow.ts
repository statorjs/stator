import { defineRoute } from '../../../../src/server/routing.ts'
import { defer } from '../../../../src/template/defer.ts'
import { html } from '../../../../src/template/html.ts'
import { read } from '../../../../src/template/read.ts'
import Draft from '../machines/draft.ts'

/** What the page's `defer` waits on. A test swaps in a promise it controls. */
export const slow = { wait: Promise.resolve() as Promise<unknown> }

export const GET = defineRoute({
  machines: [Draft],
  render: ({ DraftMachine: draft }: any) => html`
    <html>
      <body>
        <p>Count: ${read(draft, (s) => s.count)}</p>
        ${defer(() => slow.wait, { ready: () => html`<p>Loaded</p>` })}
      </body>
    </html>
  `,
})
