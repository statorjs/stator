// @env happy-dom
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { browserAllowed, defineMachine, events } from '../src/server/define-machine.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { recompute } from '../src/server/recompute.ts'
import { createRenderState, runInRender } from '../src/server/render-context.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { each } from '../src/template/each.ts'
import { html, raw } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'
import type { HtmlFragment, InstanceOf } from '../src/template/types.ts'
import { applyPatches } from '../src/wire/apply.ts'
import type { Patch } from '../src/wire/index.ts'
import { payload } from './helpers/payload.ts'

type Post = { id: string; body: string }

const Posts = defineMachine({
  name: 'PostsMachine',
  lifecycle: 'session',
  events: events({
    SET: browserAllowed(payload<{ posts: Post[] }>()),
    NOTE: browserAllowed(payload<{ note: string }>()),
  }),
  context: { posts: [] as Post[], note: '' },
  initial: 'idle',
  states: {
    idle: {
      on: {
        SET: (ctx, ev) => {
          ctx.posts = ev.posts
        },
        NOTE: (ctx, ev) => {
          ctx.note = ev.note
        },
      },
    },
  },
  selectors: { posts: (ctx) => ctx.posts, note: (ctx) => ctx.note },
})

type PostsProxy = InstanceOf<typeof Posts>

async function setup(posts: Post[], note = '') {
  const store = new MachineStore([Posts], new InMemoryStore())
  await store.bootSharedMachines()
  const runtime = new SessionRuntime('s1', store)
  await runtime.loadGraph([Posts])
  runtime.processEvent('PostsMachine', { type: 'SET', posts })
  runtime.processEvent('PostsMachine', { type: 'NOTE', note })
  const proxy = runtime.proxyFor('PostsMachine') as PostsProxy
  const state = createRenderState('s1', 'GET /')
  const render = (fn: (p: PostsProxy) => HtmlFragment): string =>
    runInRender(state, () => fn(proxy)).html
  const send = (event: Parameters<PostsProxy['send']>[0]): Patch[] => {
    runtime.processEvent('PostsMachine', event)
    return recompute(state, 'PostsMachine', runtime)
  }
  return { render, send }
}

const em = (s: string): HtmlFragment => raw(`<em>${s}</em>`)
const byId = { key: (p: Post) => p.id }

describe('a read that gives markup', () => {
  it('renders the markup, with no element around it', async () => {
    const { render } = await setup([], 'hi')
    const out = render((m) => html`<p>${read(m, (s) => em(s.note))}</p>`)
    assert.match(out, /<p><!--s:[^>]+--><em>hi<\/em><!--\/s:[^>]+--><\/p>/)
    assert.doesNotMatch(out, /object Object|data-slot/)
  })

  it('replaces the markup when it changes, and sends nothing when it does not', async () => {
    const { render, send } = await setup([], 'hi')
    document.body.innerHTML = render((m) => html`<p>${read(m, (s) => em(s.note))}</p>`)
    assert.deepEqual(send({ type: 'SET', posts: [] }), [])
    const patches = send({ type: 'NOTE', note: 'yo' })
    assert.deepEqual(
      patches.map((p) => p.op),
      ['html'],
    )
    applyPatches(patches)
    assert.equal(document.querySelector('p')?.innerHTML.replace(/<!--.*?-->/g, ''), '<em>yo</em>')
  })

  it('is the markup of its own row, and a change to one row replaces that row alone', async () => {
    const { render, send } = await setup([
      { id: 'a', body: 'one' },
      { id: 'b', body: 'two' },
    ])
    document.body.innerHTML = render(
      (m) =>
        html`<ul>${each(
          read(m, (s) => s.posts),
          (post) => html`<li>${read(post, (p) => em(p.body))}</li>`,
          byId,
        )}</ul>`,
    )
    const patches = send({
      type: 'SET',
      posts: [
        { id: 'a', body: 'one' },
        { id: 'b', body: 'TWO' },
      ],
    })
    assert.equal(patches.length, 1)
    applyPatches(patches)
    assert.deepEqual(
      Array.from(document.querySelectorAll('li em')).map((e) => e.textContent),
      ['one', 'TWO'],
    )
  })

  it('shows a later value that is not markup as escaped text', async () => {
    const { render, send } = await setup([], 'hi')
    render((m) => html`<p>${read(m, (s) => (s.note === 'hi' ? em(s.note) : s.note))}</p>`)
    const [patch] = send({ type: 'NOTE', note: '<b>x</b>' })
    assert.equal((patch as { value: string }).value, '&lt;b&gt;x&lt;/b&gt;')
  })

  it('refuses markup from a read that gave text at first', async () => {
    const { render, send } = await setup([], 'hi')
    render((m) => html`<p>${read(m, (s) => (s.note === 'hi' ? s.note : em(s.note)))}</p>`)
    assert.throws(() => send({ type: 'NOTE', note: 'yo' }), /gave text at first and markup/)
  })
})
