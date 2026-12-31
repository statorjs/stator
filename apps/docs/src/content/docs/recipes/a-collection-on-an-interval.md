---
title: A collection on an interval
description: "A busy source writes many times a second. A second collection that follows the first on a timer lets pages and machines hear of it at a pace you choose."
sidebar:
  order: 11.5
---

A [keyed collection](/guides/collections/) announces every batch of writes as soon as the current tick ends. That is right for most sources. For one that writes constantly, such as telemetry from a fleet, it means pages are patched and machines are sent events far more often than anyone can use.

Stator has no interval setting for this. A collection can be listened to from app code, and that is enough to build one: a **second collection** that copies from the first on a timer. Pages and machines read the second, and a [flow](/guides/flows/) that hears it is told at the slower pace too.

## The wrapper

```ts
// lib/every.ts
import { type Collection, collection } from '@statorjs/stator/collection'

/** A collection that follows `source`, at most once per `ms`. */
export function every<V>(source: Collection<V>, name: string, ms: number): Collection<V> {
  const out = collection<V>({ name })
  const dirty = new Set<string>(source.keys())
  let timer: ReturnType<typeof setTimeout> | undefined

  const copy = () => {
    timer = undefined
    for (const key of dirty) {
      if (source.has(key)) out.set(key, source.get(key) as V)
      else out.delete(key)
    }
    dirty.clear()
    if (source.ready) out.markReady()
    out.markStale(source.stale)
  }

  source.subscribe((change) => {
    for (const key of change.changed) dirty.add(key)
    for (const key of change.removed) dirty.add(key)
    timer ??= setTimeout(copy, ms)
  })

  copy()
  return out
}
```

```ts
// collections/robots.ts
export const robotsLive = collection<Robot>({ name: 'robots-live' })
export const robots = every(robotsLive, 'robots', 5_000)
```

`boot.ts` writes `robotsLive` as fast as the source produces. Everything else reads `robots`.

## What it does

- **The window opens at the first change.** A change starts a timer. Every change before it fires is remembered by key. When it fires, each remembered key is copied once at its current value, and the next change opens the next window. A quiet source costs nothing.
- **A key that changed ten times is copied once.** Only its latest value moves, which is the saving.
- **A key set and then removed inside one window ends up removed**, because the copy looks at what the source holds when the timer fires.
- **`ready` and `stale` follow** on the same timer.

## Variations

The same shape gives other pacing with a small change to when `copy` runs:

- **A debounce**: clear and restart the timer on every change, so the copy waits for the source to go quiet.
- **A window per key**: keep a timer per key in a `Map`, so one noisy record does not hold back a quiet one.
- **A fixed tick**: replace the timer with `setInterval(copy, ms)` and skip the run when `dirty` is empty.

## Things to know

- The wrapper's timer is not tied to the server's shutdown. For a clean exit, return a function from `every` that clears the timer and stops the listener, and call it from your [`boot.ts` teardown](/recipes/startup-and-background-work/).
- Under `stator dev`, an edit that reaches this module runs `every` again. The second collection is found by its name and reused, and the extra listener copies values that are already there, which announces nothing.
- The copy runs from a timer, outside any machine, so it is free to write. A machine [never writes a collection during a transition](/guides/collections/#a-machine-never-writes-during-a-transition).
