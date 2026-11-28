// Type-level tests for the route half of the reads rename: `machines:` is
// accepted on defineRoute, defineApiRoute and defineDataRoute, `reads:` still
// is, and a page may declare neither. Checked by `tsc --noEmit`.
import { defineApiRoute, defineDataRoute, defineRoute } from '../src/server/index.ts'
import { html } from '../src/template/index.ts'
import CounterMachine from './fixtures/machines/counter.ts'

defineRoute({ machines: [CounterMachine], render: () => html`<p></p>` })
defineRoute({ reads: [CounterMachine], render: () => html`<p></p>` })
// `reads` was required on a page; neither name is now.
defineRoute({ render: () => html`<p></p>` })

defineApiRoute({ machines: [CounterMachine], handler: () => new Response(null) })
defineApiRoute({ reads: [CounterMachine], handler: () => new Response(null) })

defineDataRoute({ machines: [CounterMachine], handler: () => 'x' })
defineDataRoute({ reads: [CounterMachine], handler: () => 'x' })

// The definitions carry the list under both names.
const page = defineRoute({ machines: [CounterMachine], render: () => html`<p></p>` })
const same: typeof page.reads = page.machines
void same

// @ts-expect-error machines takes machine definitions
defineRoute({ machines: ['CounterMachine'], render: () => html`<p></p>` })
