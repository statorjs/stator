import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { defineApiRoute, defineDataRoute, defineRoute } from '../src/server/index.ts'
import { html } from '../src/template/index.ts'
import CounterMachine from './fixtures/machines/counter.ts'

// The route half of the reads rename: `machines:` is the new name on all
// three route definers; `reads:` keeps working as a deprecated alias until
// 4.0. Internal fields (`route.reads`) stay what the server reads, so a
// definition carries the one array under both names.

const render = () => html`<p></p>`
const handler = () => new Response(null)
const data = () => 'x'

const definers = {
  defineRoute: (c: object) => defineRoute({ render, ...c }),
  defineApiRoute: (c: object) => defineApiRoute({ handler, ...c }),
  defineDataRoute: (c: object) => defineDataRoute({ handler: data, ...c }),
  "defineApiRoute({ method: 'GET' })": (c: object) =>
    defineApiRoute({ method: 'GET', handler: data, ...c }),
}

describe('routes declare machines:, with reads: as its old name', () => {
  for (const [name, define] of Object.entries(definers)) {
    describe(name, () => {
      it('machines: declares the list the server reads from route.reads', () => {
        const route = define({ machines: [CounterMachine] }) as {
          machines: unknown[]
          reads: unknown[]
        }
        assert.deepStrictEqual(route.reads, [CounterMachine])
        assert.equal(route.machines, route.reads)
      })

      it('reads: still declares it', () => {
        const route = define({ reads: [CounterMachine] }) as {
          machines: unknown[]
          reads: unknown[]
        }
        assert.deepStrictEqual(route.machines, [CounterMachine])
        assert.equal(route.machines, route.reads)
      })

      it('neither is an empty list', () => {
        const route = define({}) as { machines: unknown[]; reads: unknown[] }
        assert.deepStrictEqual(route.machines, [])
        assert.deepStrictEqual(route.reads, [])
      })

      it('the list is copied, not shared with the config', () => {
        const list = [CounterMachine]
        const route = define({ machines: list }) as { machines: unknown[] }
        assert.notEqual(route.machines, list)
      })

      it('declaring both throws, naming the one to keep', () => {
        assert.throws(
          () => define({ machines: [CounterMachine], reads: [CounterMachine] }),
          /got both machines and reads — keep machines \(reads is its old name\)/,
        )
      })

      it('one array under both names, as a spread config carries, is not both', () => {
        const list = [CounterMachine]
        const route = define({ machines: list, reads: list }) as { machines: unknown[] }
        assert.deepStrictEqual(route.machines, [CounterMachine])
      })
    })
  }

  it('a definition spread back with one name overridden takes the override, under either name', () => {
    for (const [name, define] of Object.entries(definers)) {
      const base = define({ machines: [] }) as object
      for (const key of ['machines', 'reads']) {
        const route = define({ ...base, [key]: [CounterMachine] }) as {
          machines: unknown[]
          reads: unknown[]
        }
        assert.deepStrictEqual(route.machines, [CounterMachine], `${name}: ${key}`)
        assert.equal(route.machines, route.reads)
      }
    }
  })

  it("an override that is another definition's list is taken, under either name", () => {
    for (const [name, define] of Object.entries(definers)) {
      const empty = define({ machines: [] }) as object
      const other = define({ machines: [CounterMachine] }) as {
        machines: unknown[]
        reads: unknown[]
      }
      for (const override of [{ machines: other.machines }, { reads: other.reads }]) {
        const route = define({ ...empty, ...override }) as { machines: unknown[]; reads: unknown[] }
        const label = `${name}: ${Object.keys(override)[0]}`
        assert.deepStrictEqual(route.machines, [CounterMachine], label)
        assert.equal(route.machines, route.reads, label)
      }
      assert.ok(!Object.keys(other).includes('reads'), name)
      assert.ok(!('reads' in { ...other }), name)
    }
  })

  it('the both-set error names the definer', () => {
    assert.throws(
      () => defineApiRoute({ machines: [], reads: [], handler }),
      /^Error: stator: defineApiRoute got both/,
    )
    assert.throws(
      () => defineRoute({ machines: [], reads: [], render }),
      /^Error: stator: defineRoute got both/,
    )
  })
})
