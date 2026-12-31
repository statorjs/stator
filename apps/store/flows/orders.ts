import { defineFlow, to } from '@statorjs/stator/server'
import AdminMachine from '../machines/admin.ts'
import CartMachine from '../machines/cart.ts'
import InventoryMachine from '../machines/inventory.ts'
import OrdersMachine from '../machines/orders.ts'

// The cart reads the inventory to know what can still be bought, and an
// order that is placed has to come off that same inventory. Written on the
// machines, that is each importing the other. Written here, neither does.

/** An order that was paid for takes its items out of stock. */
export const takeFromStock = defineFlow({
  from: CartMachine,
  event: 'orderPlaced',
  send: (placed) => to(InventoryMachine, { type: 'ORDER_PLACED', items: placed.items }),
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
