import { defineFlow, to } from '@statorjs/stator/server'
import AdminMachine from '../machines/admin.ts'
import CartMachine from '../machines/cart.ts'
import InventoryMachine from '../machines/inventory.ts'
import OrdersMachine from '../machines/orders.ts'

// The cart reads the inventory to know what can still be bought, and an
// order that is placed has to come off that same inventory. Written on the
// machines, that is each importing the other. Written here, neither does.

// The stock is the inventory's to give. The cart asks, the inventory's own
// guard decides, and the answer comes back here before the card is charged.

/** A cart that is placing an order asks for its items to be held. */
export const reserveStock = defineFlow({
  from: CartMachine,
  event: 'reserveRequested',
  send: (asked) => to(InventoryMachine, { type: 'RESERVE', items: asked.items }),
})

/** The inventory held them. The cart that asked goes on to charge. */
export const stockReserved = defineFlow({
  from: InventoryMachine,
  event: 'reserved',
  send: () => to(CartMachine, { type: 'RESERVED' }),
})

/** The inventory could not. The cart that asked is told what was short. */
export const stockRefused = defineFlow({
  from: InventoryMachine,
  event: 'reserveRefused',
  send: (refused) => to(CartMachine, { type: 'RESERVE_REFUSED', short: refused.short }),
})

/** A declined charge gives back what was held for it. */
export const releaseStock = defineFlow({
  from: CartMachine,
  event: 'reservationReleased',
  send: (released) => to(InventoryMachine, { type: 'RELEASE', items: released.items }),
})

/** The same order is written in the log everybody can see. */
export const logOrder = defineFlow({
  from: CartMachine,
  event: 'orderPlaced',
  send: ({ receiptId, amountCents, summary }) =>
    to(OrdersMachine, { type: 'ORDER_PLACED', receiptId, amountCents, summary }),
})

/** An admin asked for more of something. Only an admin's machine says so. */
export const orderRestock = defineFlow({
  from: AdminMachine,
  event: 'restockRequested',
  send: (requested) => to(InventoryMachine, { type: 'RESTOCK_ORDERED', ...requested }),
})
