import { defineRoute } from '../../../../src/server/routing.ts'
import { on } from '../../../../src/template/directives/on.ts'
import { html } from '../../../../src/template/html.ts'
import { read } from '../../../../src/template/read.ts'
import Desk from '../machines/desk.ts'

export const GET = defineRoute({
  machines: [Desk],
  render: ({ DeskMachine: desk }: any) =>
    html`<p>Count: ${read(desk, (d: any) => d.count)}</p>
<button ${on('click', () => desk.send({ type: 'REGISTER', email: 'a@x' }))}>register</button>
<button ${on('click', () => desk.send({ type: 'CLOSE' }))}>close</button>
<button ${on('click', () => desk.send({ type: 'BOOM' }))}>boom</button>`,
})
