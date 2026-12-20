import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'
import { read } from '../../../../src/template/read.ts'
import Bystander from '../machines/bystander.ts'
import Countdown from '../machines/session-countdown.ts'

export const GET = defineRoute({
  machines: [Countdown, Bystander],
  render: ({ SessionCountdownMachine: countdown, BystanderMachine: bystander }: any) => html`
    <html>
      <body>
        <p>Status: ${read(countdown, (s) => s.status)}</p>
        <p>Pokes: ${read(bystander, (s) => s.pokes)}</p>
      </body>
    </html>
  `,
})
