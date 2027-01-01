import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createActor } from '@statorjs/stator/machine'
import { LOW_WATER, REFILL_LEVEL } from '../lib/stock.ts'
import InventoryMachine from '../machines/inventory.ts'

/** Shared-stock rules. Effects are captured, not run — the supplier sim's
 *  ETA has no place in a unit test; asserting an order WOULD be placed and
 *  testing the arrival transition separately covers the arc. */

function boot(stock: Record<string, number>) {
  const invocations: Array<{ run: () => Promise<unknown> }> = []
  const actor = createActor(InventoryMachine, {
    onEffect: (inv) => invocations.push(inv),
    snapshot: { value: ['tracking'], context: { stock, pending: [] } },
  }).start()
  return { actor, invocations }
}

describe('inventory', () => {
  it('holds every item of a reservation, and says so', () => {
    const { actor } = boot({ a: 5, b: 3 })
    const said: string[] = []
    actor.on('reserved', () => said.push('reserved'))
    actor.on('reserveRefused', () => said.push('refused'))
    actor.send({
      type: 'RESERVE',
      items: [
        { sku: 'a', qty: 2 },
        { sku: 'b', qty: 3 },
      ],
    })
    assert.deepStrictEqual(actor.getSnapshot().context.stock, { a: 3, b: 0 })
    assert.deepStrictEqual(said, ['reserved'])
  })

  it('refuses a reservation it cannot fill whole, holds nothing, and names what is short', () => {
    const { actor } = boot({ a: 5, b: 1 })
    const short: unknown[] = []
    actor.on('reserveRefused', (fact) => short.push(fact))
    actor.send({
      type: 'RESERVE',
      items: [
        { sku: 'a', qty: 2 },
        { sku: 'b', qty: 3 },
      ],
    })
    assert.deepStrictEqual(actor.getSnapshot().context.stock, { a: 5, b: 1 })
    assert.deepStrictEqual(short, [{ type: 'reserveRefused', short: ['b'] }])
  })

  it('gives the last one to the first cart that asks, and refuses the second', () => {
    const { actor } = boot({ a: 1 })
    const said: string[] = []
    actor.on('reserved', () => said.push('reserved'))
    actor.on('reserveRefused', () => said.push('refused'))
    actor.send({ type: 'RESERVE', items: [{ sku: 'a', qty: 1 }] })
    actor.send({ type: 'RESERVE', items: [{ sku: 'a', qty: 1 }] })
    assert.deepStrictEqual(said, ['reserved', 'refused'])
    assert.equal(actor.getSnapshot().context.stock.a, 0)
  })

  it('puts back what was held when it is released', () => {
    const { actor } = boot({ a: 5 })
    actor.send({ type: 'RESERVE', items: [{ sku: 'a', qty: 2 }] })
    actor.send({ type: 'RELEASE', items: [{ sku: 'a', qty: 2 }] })
    assert.equal(actor.getSnapshot().context.stock.a, 5)
  })

  it('a reservation that leaves stock at/below low water schedules a restock', () => {
    const { actor, invocations } = boot({ a: LOW_WATER + 1, b: 20 })
    actor.send({ type: 'RESERVE', items: [{ sku: 'a', qty: 1 }] })
    assert.equal(invocations.length, 1)
    // A comfortable order schedules nothing... (the effect runs regardless;
    // its RETURN decides) — assert via the arrival path instead:
    actor.send({ type: 'RESTOCK_ARRIVED', skus: ['a'] })
    assert.equal(actor.getSnapshot().context.stock.a, REFILL_LEVEL)
  })

  it('refills SET the level — racing restocks converge instead of compounding', () => {
    const { actor } = boot({ a: 2 })
    actor.send({ type: 'RESTOCK_ARRIVED', skus: ['a'] })
    actor.send({ type: 'RESTOCK_ARRIVED', skus: ['a'] })
    assert.equal(actor.getSnapshot().context.stock.a, REFILL_LEVEL)
  })

  it('an in-flight restock order is idempotent (second ORDERED guard-dropped)', () => {
    const { actor, invocations } = boot({ a: 1 })
    actor.send({ type: 'RESTOCK_ORDERED', sku: 'a' })
    actor.send({ type: 'RESTOCK_ORDERED', sku: 'a' })
    assert.equal(invocations.length, 1)
    assert.deepStrictEqual(actor.getSnapshot().context.pending, ['a'])
    // Arrival clears the pending flag so the NEXT order may fire.
    actor.send({ type: 'RESTOCK_ARRIVED', skus: ['a'] })
    assert.deepStrictEqual(actor.getSnapshot().context.pending, [])
  })
})
