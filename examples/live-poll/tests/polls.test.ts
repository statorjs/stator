import { createActor, type SessionRef } from '@statorjs/stator/machine'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import PollsMachine from '../machines/polls.ts'

// The machine alone, no server: events in, context and selectors out. In the
// app the framework says which session a vote came from. Here the test does.
const start = () => {
  const polls = createActor(PollsMachine).start()
  polls.send({ type: 'CREATE_POLL', question: 'Tabs or spaces?', options: ['Tabs', 'Spaces'] })
  const ctx = () => polls.getSnapshot().context
  const poll = () => PollsMachine.selectors.summaries(ctx())[0]!
  const results = () => PollsMachine.selectors.results(ctx())(poll().id)
  const vote = (optionId: string, session: string) =>
    polls.send(
      { type: 'VOTE', pollId: poll().id, optionId },
      { system: false, claims: undefined, session: session as SessionRef },
    )
  const votedFor = (session: string) =>
    PollsMachine.selectors.votedFor(ctx())(poll().id, session as SessionRef)
  return { polls, poll, results, vote, votedFor }
}

describe('polls', () => {
  it('counts one vote per session', () => {
    const { poll, results, vote } = start()
    const [tabs, spaces] = results()
    vote(tabs!.id, 'a')
    vote(spaces!.id, 'a') // the same session again, for the other option
    vote(spaces!.id, 'b')
    assert.equal(poll().votes, 2)
    assert.deepEqual(results().map((o) => [o.text, o.count, o.pct]), [
      ['Tabs', 1, '50.0'],
      ['Spaces', 1, '50.0'],
    ])
  })

  it('tells each session what it voted for, and nobody else', () => {
    const { results, vote, votedFor } = start()
    const [tabs] = results()
    vote(tabs!.id, 'a')
    assert.equal(votedFor('a'), tabs!.id)
    assert.equal(votedFor('b'), null)
  })

  it('refuses a vote that names no session', () => {
    const { poll, polls, results } = start()
    polls.send({ type: 'VOTE', pollId: poll().id, optionId: results()[0]!.id }, { system: true })
    assert.equal(poll().votes, 0)
  })

  it('refuses a vote for an option the poll does not have', () => {
    const { poll, vote } = start()
    vote('nope', 'a')
    assert.equal(poll().votes, 0)
  })

  it('refuses a poll with fewer than two real options', () => {
    const { polls } = start()
    polls.send({ type: 'CREATE_POLL', question: 'Alone?', options: ['Yes', '  '] })
    assert.equal(PollsMachine.selectors.totalCount(polls.getSnapshot().context), 1)
  })
})
