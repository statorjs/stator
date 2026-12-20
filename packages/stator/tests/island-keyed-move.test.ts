// @env happy-dom
// A keyed-list move takes a row out of the document and puts it straight back.
// An island inside that row is the same element before and after, so it must
// come through still wired, with its client state as it was.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { defineElement, machine, StatorElement, use } from '../src/client/index.ts'
import { findRegion, moveWithin, removeAt } from '../src/wire/region-apply.ts'

const Counter = machine(
  { n: 0 },
  {
    on: {
      INC: (s: { n: number }) => {
        s.n += 1
      },
    },
  },
)

let setups = 0
let teardowns = 0

class MoveProbe extends StatorElement {
  counter = use(Counter, () => ({ n: Number(this.getAttribute('start') ?? 0) }))
  protected override setup(): void {
    setups += 1
    this.track(() => {
      teardowns += 1
    })
  }
}
defineElement(MoveProbe, 'move-probe')

const microtask = () => new Promise<void>((resolve) => queueMicrotask(resolve))

async function mount(): Promise<{ start: Comment; end: Comment; probe: MoveProbe }> {
  document.body.innerHTML = ''
  await microtask()
  setups = 0
  teardowns = 0
  document.body.innerHTML =
    '<ul><!--s:list--><li><move-probe start="5"></move-probe></li><li>b</li><li>c</li><!--/s:list--></ul>'
  const region = findRegion(document.body, 'list')
  if (!region) throw new Error('markers not found')
  return { ...region, probe: document.querySelector('move-probe') as MoveProbe }
}

describe('an island in a keyed row', () => {
  it('is set up once and keeps its state when the row moves', async () => {
    const { start, end, probe } = await mount()
    assert.equal(setups, 1)
    probe.counter.send('INC')
    assert.equal(probe.counter.n, 6)

    moveWithin(start, end, 0, 2)
    await microtask()

    assert.equal(document.querySelector('ul')!.lastElementChild!.firstElementChild, probe)
    assert.equal(setups, 1, 'setup ran again')
    assert.equal(teardowns, 0, 'bindings were disposed')
    // Still running, and not seeded back to its starting value.
    probe.counter.send('INC')
    assert.equal(probe.counter.n, 7)
  })

  it('is torn down when the row is removed', async () => {
    const { start, end } = await mount()
    removeAt(start, end, 0)
    await microtask()
    assert.equal(teardowns, 1)
  })
})
