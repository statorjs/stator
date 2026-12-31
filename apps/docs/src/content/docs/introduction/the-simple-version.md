---
title: The simple version
description: "Stator explained without framework vocabulary: your page matches your database, with fewer places for things to break."
sidebar:
  order: 2
---

This page explains Stator without framework vocabulary. If you already think in components, hooks, and hydration, you may prefer [What is Stator?](/introduction/what-is-stator/), which describes the same thing in that language.

## The one-sentence version

Your data lives in a database on the server. Stator renders your page where the data lives, and keeps the page matching it.

## The problem it removes

Most web apps today are two programs. A server program owns the data, and a browser program redraws the screen. Between them sits glue: API endpoints, fetch calls, JSON parsing, loading spinners, and client-side copies of data that go stale the moment someone else changes something.

Most bugs live in the glue. The page shows a stale value. The spinner never stops. Two parts of the screen disagree about what's true.

Stator is one program. The server owns the data and renders the page. When data changes, the browser doesn't ask the server again what's true. The server sends a small instruction: "change this bit." It names only the number that changed, or the one new row. Nothing else moves.

There is no client-side copy of your data, so there is no copy to go stale, no cache to invalidate, and no loading state to manage. You don't have to be careful to get this. The work, and its bugs, are not there.

## What writing it feels like

You write two things: the rules for your data, and what the page looks like.

The rules live in one file. Stator calls this a **machine**. It is your data plus the list of events that are allowed to change it:

```ts
import { defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'

export default defineMachine({
  name: 'NotesMachine',
  lifecycle: 'session',
  events: events({ ADD: v.object({ text: v.string() }) }),
  context: { notes: [] as Array<{ id: number; text: string }> },
  initial: 'ready',
  states: {
    ready: {
      on: {
        ADD: (ctx, ev) => {
          ctx.notes.push({ id: ctx.notes.length + 1, text: ev.text })
        },
      },
    },
  },
  selectors: { all: (ctx) => ctx.notes },
})
```

The page reads from it. `read()` and `read:` mark the parts that stay live:

```astro
---
import Notes from '../machines/notes.ts'

const [notes] = Stator.machines([Notes])
---

<ul>
  {each(read(notes, (n) => n.all), (note) => <li read:text={note.text}></li>, { key: (n) => n.id })}
</ul>
<button on:click={() => notes.send({ type: 'ADD', text: 'hello' })}>
  Add a note
</button>
```

That's the whole app. Clicking the button sends the `ADD` event to the server, the machine updates, and the list on your page grows by one row. You wrote no fetch call, no endpoint, no JSON handling, and no code to update the screen.

## The part that feels like magic

Because the server owns the page, it can update everyone's page. Open the [live poll example](https://github.com/statorjs/stator/tree/main/examples/live-poll) in two browser windows and vote in one. The other window's bars move by themselves. You write no code for that either. The server knows what changed and tells every open page.

## What's the catch

Every interaction is a round trip to the server. On a normal connection that is fast enough that you won't notice in most apps: forms, lists, dashboards, anything where the data is the point. A few things must respond instantly with no network at all (a theme toggle, a drawing canvas). For those, Stator lets a small piece of the page run in the browser. You choose that deliberately, when you need it, and most pages need none.

Stator is also young. The fundamentals of the approach are settled. What is still being learned is where its rough edges are.

## Where to go next

- [Quick start](/introduction/quick-start/): running in a few minutes with `pnpm create stator`
- [What is Stator?](/introduction/what-is-stator/): the same ideas, in framework terms, with comparisons to React, Astro, and LiveView
