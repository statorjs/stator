import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'
import { read } from '../../../../src/template/read.ts'
import Clock from '../machines/clock.ts'

// Reads a shared machine only: a GET here establishes no session.
export const GET = defineRoute({
  machines: [Clock],
  render: ({ ClockMachine: clock }: any) => html`
    <html>
      <body>
        <p>Ticks: ${read(clock, (s) => s.ticks)}</p>
      </body>
    </html>
  `,
})
