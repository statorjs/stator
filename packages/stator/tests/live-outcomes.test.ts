import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { liveOutcomeErrors } from '../src/build/live-outcomes.ts'

const root = resolve(fileURLToPath(import.meta.url), '../fixtures/live-outcomes')
const route = (name: string) => resolve(root, 'routes', name)

describe('a page whose event waits on an effect', () => {
  it('is refused when it is not live, naming the event, the machine and the state', async () => {
    const errors = await liveOutcomeErrors(root, [route('still.stator')])
    assert.equal(errors.length, 1)
    assert.match(errors[0]!, /routes\/still\.stator: this page can send SAVE to "Editor"/)
    assert.match(errors[0]!, /takes Editor to "saving"/)
    assert.match(errors[0]!, /Mark the page `\/\/ @stator live`/)
  })

  it('is taken when it is live', async () => {
    assert.deepStrictEqual(await liveOutcomeErrors(root, [route('live.stator')]), [])
  })

  it('does not count a write after a change, which nothing waits on', async () => {
    assert.deepStrictEqual(await liveOutcomeErrors(root, [route('touch.stator')]), [])
  })
})
