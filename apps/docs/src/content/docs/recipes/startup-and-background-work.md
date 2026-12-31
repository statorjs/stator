---
title: Startup work & background sources
description: "A boot.ts hook runs once when the server starts. It is the home for a long-lived source that polls or subscribes to an external system and feeds the shared-machine graph. A source somebody has to be watching is a machine with a key that polls on its own timer."
sidebar:
  order: 11
---

Some state does not come from a request. A fleet's telemetry, an upstream price feed and a queue you drain are driven by the server's clock, not a user's click, and they run whether or not anyone is looking. That is what `boot.ts` is for.

A `boot.ts` at the project root is discovered automatically, like `middleware.ts`, and runs **once when the server starts listening**. Its job is to install a long-lived source, such as a poll or a subscription, that dispatches events into the shared-machine graph.

## The pattern: source in, events out

```ts
// boot.ts
import { defineBoot } from '@statorjs/stator/server'
import FleetMachine from './machines/fleet.ts'

export default defineBoot(async ({ dispatch }) => {
  // query config once at boot
  const cfg = await fetchFleetConfig()
  await dispatch(FleetMachine, { type: 'CONFIGURED', cfg })

  // then a long-lived poll feeding the graph
  const timer = setInterval(async () => {
    await dispatch(FleetMachine, { type: 'TICK', data: await poll() })
  }, 30_000)

  // teardown — composed into graceful shutdown
  return () => clearInterval(timer)
})
```

`boot` acts as the app itself, so a shared machine's `access` rule is not asked. Mark the events it sends [`serverOnly`](/recipes/server-only-events/), as `CONFIGURED: serverOnly<{ cfg: FleetConfig }>()` in the machine's `events()` map, or a browser the machine lets in could send a `TICK` of its own.

A source whose data is records, not events for a machine to judge, writes a [keyed collection](/guides/collections/) instead: `robots.set(id, robot)` in the poll, with no machine in between. Pages read the records directly. A shared machine that needs to react is told by a [flow](/guides/flows/) that hears the collection:

```ts
// flows/robots.ts
import { defineFlow, to } from '@statorjs/stator/server'
import { robots } from '../collections/robots.ts'
import AlertsMachine from '../machines/alerts.ts'

export const robotsChanged = defineFlow({
  from: robots,
  event: 'changed',
  // One fact for a batch of writes: the keys written and the keys removed.
  send: (change) =>
    to(AlertsMachine, { type: 'ROBOTS_CHANGED', changed: [...change.changed], removed: [...change.removed] }),
})
```

`boot.ts` runs once per process. A dev restart runs it again, and an in-process rebuild does not. Tests that only call `app.fetch` never trigger it, because it fires from `listen`. Return a teardown and the framework runs it on `SIGTERM`/`SIGINT` before closing the server, so a subscription's `unsubscribe` or a timer's `clearInterval` is not left racing the exit.

## Boot is a *source*, not a controller

The `BootContext` is narrow on purpose: `dispatch`, `presence` and a read-only `config`. There is no `listen`/`fetch`, no raw Hono app and no store. Boot supplies events, and the machine supplies meaning. Every policy decision (when to act, whether to act, how to react) belongs in the chart, not in this closure.

For example, do not debounce the poll in `boot.ts`. Send a plain `TICK` on the timer and let the machine's **guard** decide:

```ts title="machines/fleet.ts"
// the guard owns the cadence policy
TICK: {
  when: (ctx) => ctx.status === 'active',   // ignore ticks while idle
  // ...
}
```

The behavior is then readable in one file, and you can unit-test it with no server and no timers:

```ts
const fleet = createActor(FleetMachine).start()
fleet.send({ type: 'TICK' })
expect(fleet.getSnapshot().value).toEqual(['idle'])  // guard-dropped while idle
```

Environment variables are ambient: read `process.env.MY_KEY` directly (`.env` is loaded before boot runs). Use `config` when you need the framework's own settings, such as `config.origin` for outbound URLs.

## Work only for what someone is watching: a machine with a key

A source that matters only while somebody is looking at it does not belong in `boot.ts`. Make it a shared machine with a `key`. There is an instance for each thing being watched, `load` fills it before the first page renders, and an `after` timer fetches again while the instance is held.

```ts
// machines/forecast.ts
import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import * as v from 'valibot'
import { knownPlace } from '../lib/known-places.ts'
import { type PlaceData, fetchPlace } from '../lib/forecasts.ts'

const POLL_MS = 15 * 60_000

// Every event is the server's. A browser sends this machine nothing.
const ForecastEvents = events({
  POLL: serverOnly(),
  LOADED: serverOnly<{ data: PlaceData }>(),
})
type ForecastEvent = typeof ForecastEvents

export default defineMachine({
  name: 'Forecast',
  lifecycle: 'shared',
  key: v.string(),
  // A forecast is the same for every visitor. `load` decides which exist.
  access: () => true,
  load: async (key) => {
    const place = knownPlace(key)
    if (!place) return undefined
    return { context: { data: await fetchPlace(place.lat, place.lon) } }
  },
  events: ForecastEvents,
  context: { data: undefined as PlaceData | undefined },
  initial: 'watching',
  states: {
    watching: {
      after: [{ delay: POLL_MS, send: { type: 'POLL' } }],
      on: {
        POLL: {
          to: 'fetching',
          effect: async (_ctx, _ev, meta): Promise<ForecastEvent | null> => {
            const place = knownPlace(meta.key)
            if (!place) return null
            return { type: 'LOADED', data: await fetchPlace(place.lat, place.lon) }
          },
        },
      },
    },
    fetching: {
      on: { LOADED: { to: 'watching', do: (ctx, ev) => { ctx.data = ev.data } } },
    },
  },
  selectors: { data: (ctx) => ctx.data },
})
```

A page names the instance it shows, and that is all it takes to start the polling:

```astro
---
// @stator live
import Forecast from '../../machines/forecast.ts'

const [forecast] = Stator.machines((request) => [Forecast.at(request.params.id)])
---
```

What this gets you:

- **It stops when nobody needs it.** An instance is needed while a live page that named it is open and while one of its effects is running. A minute after it was last reached it leaves memory and its timers are cancelled. The instance's own timer firing is not a reach, so polling does not keep itself alive. `idle` on the machine sets the time in milliseconds.
- **It starts again on the next visit.** The next reach brings the instance back through `load`, so the page is shown a fresh forecast and never an empty one.
- **Ten tabs cost one fetch.** Everybody who opens the same key reads the same instance.
- **There is no teardown to write.** An `after` timer never holds the process open, so the server closes without waiting on one.

:::danger[`load` is the guard on which keys exist]
`access: () => true` lets anyone reach the machine, and a key comes from the URL, so the visitor chooses it. `load` is what stands between that and the server fetching for any key somebody types. It answers only for a place the server already knows, and `undefined` for anything else, which is a page that is not found. A machine with a key that anyone may reach must have a `load`, and the `load` must check the key against something the server holds.
:::

The [`weather` example](https://github.com/statorjs/stator/tree/main/examples/weather) is this pattern running, with a refresh a visitor can ask for.

## Work only for what someone is watching: one loop

When one source feeds everything, such as a single upstream connection, the loop stays in `boot.ts` and asks who is there. `presence.sessions()` says which live pages are open right now, so the loop can refresh what is being watched often and the rest rarely:

```ts
// boot.ts
import { defineBoot } from '@statorjs/stator/server'
import Feeds from './machines/feeds.ts'

export default defineBoot(({ dispatch, presence }) => {
  let tick = 0
  const timer = setInterval(async () => {
    const watched = new Set((await presence.sessions()).map((p) => p.route))
    const all = ++tick % 60 === 0 // everything, once a minute
    for (const source of SOURCES) {
      if (all || watched.has(source.route)) {
        await dispatch(Feeds, { type: 'REFRESH', source: source.id })
      }
    }
  }, 1000)
  return () => clearInterval(timer)
})
```

`route` is the route's pattern (`/r/:id`), and `params` holds the values for the page that is open, so a loop can also work per item. An entry says which page is open and not whose session it is. The set is read from the live connections on each tick: when the last viewer leaves, the route drops out by the next tick and there is no count to keep. Only `live: true` pages are present, and it covers this process's connections only.

## When *not* to reach for it

`boot.ts` is for sources that run whether or not anyone is viewing. If your data is **viewer-driven**, there are better tools:

- **Someone is looking at it** (a forecast, a dashboard they opened). Make it [a machine with a key that polls on an `after` timer](#work-only-for-what-someone-is-watching-a-machine-with-a-key). When the last page closes the instance is let go, so you never poll for data nobody wants.
- **It reacts to something in the app** (an order was placed, a threshold crossed). That is a machine **effect** on the transition, or a [flow](/guides/flows/) from the machine that announced it. No boot hook is needed.

Reach for `boot.ts` when the source is autonomous and lives as long as the server (telemetry, an external feed, a queue) and there is no request to hang it on.
