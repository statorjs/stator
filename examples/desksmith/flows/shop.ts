import { defineFlow, to } from '@statorjs/stator/server'
import AdminMachine from '../machines/admin.ts'
import CartMachine from '../machines/cart.ts'
import CheckoutMachine from '../machines/checkout.ts'

// What happens between the shop's machines. Every machine named here is
// whole without this file: the cart knows nothing of the checkout or of the
// admin page, and neither imports it to be told something.

/** An order that is placed empties the cart of the session that placed it. */
export const clearCart = defineFlow({
  from: CheckoutMachine,
  event: 'ORDER_PLACED',
  send: () => to(CartMachine, { type: 'CLEAR' }),
})

/** The admin page watches every cart. Many carts, one machine: each change
 *  is one event to the one instance, and no cart hears of another. The row
 *  is kept under the session's reference, which is not the id in its cookie. */
export const tellAdminOfCart = defineFlow({
  from: CartMachine,
  event: ['ITEM_ADDED', 'ITEM_REMOVED', 'ITEM_QUANTITY_CHANGED', 'CART_CLEARED'],
  when: (_cart, { who }) => who.session,
  send: (cart, _helpers, session) =>
    to(AdminMachine, { type: 'SESSION_CART_CHANGED', ...cart, session }),
})
