import Checkout from '../../../../../../examples/desksmith/machines/checkout.ts'
import { defineRoute } from '../../../../src/server/routing.ts'
import { on } from '../../../../src/template/directives/on.ts'
import { html } from '../../../../src/template/html.ts'

/** A stand-in for desksmith's checkout page: the events its form sends. */
export const GET = defineRoute({
  machines: [Checkout],
  render: ({ CheckoutMachine: checkout }: any) => html`
    <form ${on('submit', checkout.submit('SUBMIT_SHIPPING'))}><input name="name" /><input name="address" /></form>
    <form ${on('submit', checkout.submit('SUBMIT_PAYMENT'))}><input name="card" /></form>
  `,
})
