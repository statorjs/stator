---
title: Async effects
description: "Do I/O from a transition, such as a payment, an API call or a database write, without holding anything up."
sidebar:
  order: 12
---

Actions and guards are synchronous: they compute the next state and nothing else. When a transition needs I/O, such as charging a card, calling an API or writing to a database, declare an **effect**:

```ts
states: {
  reviewing: {
    on: {
      SUBMIT: {
        to: 'submitting',
        effect: async (ctx, ev, meta): Promise<Events | null> => {
          try {
            const res = await charge(ctx.total, ev.token, meta.effectId)
            return { type: 'CHARGE_OK', chargeId: res.id }
          } catch {
            return { type: 'CHARGE_FAILED', reason: 'declined' }
          }
        },
      },
    },
  },
  submitting: {
    on: {
      CHARGE_OK: { to: 'confirmed', do: (ctx, ev) => { ctx.chargeId = ev.chargeId } },
      CHARGE_FAILED: { to: 'reviewing', do: (ctx, ev) => { ctx.error = ev.reason } },
    },
  },
},
```

The shape is always **pending state now, completion event later**. `SUBMIT` commits `submitting` synchronously, so the user sees "processing" in the POST response. The effect runs after commit, and whatever event it returns is dispatched like any other: `CHARGE_OK` lands in `submitting` and moves on.

## The rules that keep this safe

- **The response never waits.** Effects run after the POST has returned. The session lock is never held during I/O, so other events on the same session proceed normally.
- **Effects are infallible by construction.** The return type is `Promise<Events | null>`, so catch inside and return your failure event (`null` means fire-and-forget). A throw is logged and dropped, never a crash.
- **Give what an effect waits on a deadline.** A machine that moves to a waiting state and whose effect never answers stays there, and nothing retries it. Pass `AbortSignal.timeout(ms)` to a `fetch`, or give the waiting state an `after` that sends a failure event.
- **Snapshots, not live state.** `ctx` and `ev` are commit-time clones. If a completion needs current state, put that logic in the completion event's own guards and actions, which run against live state.
- **Stale completions drop themselves.** A completion event is an ordinary event. If the machine has moved to a state with no handler for it, it's ignored. No cancellation machinery is needed.
- **Annotate the return type.** TypeScript's inference defers arrows inside `defineMachine`, so write `: Promise<Events | null>` explicitly. Without it you get a compile error. With it, an undeclared completion event type is a compile error too.

## Where completions show up

The completion re-enters through the normal event path: state persists, and [live routes](/guides/realtime-sse/) see the change over SSE immediately. Non-live pages show it on their next request. Until then, the pending state is what the user sees.

**Mark a completion `serverOnly`** in the machine's `events()` map, as in `CHARGE_OK: serverOnly<{ chargeId: string }>()`, and a browser that posts it is refused. Without the mark a browser can send it, and a completion that says a card was charged must not be something a visitor can type. See [server-only events](/recipes/server-only-events/).

`meta.effectId` is unique per logical invocation, and a re-invoked entry effect keeps its id. Pass it to external calls as an idempotency key and use it to correlate logs.

## Who the effect is for

An effect often writes on somebody's behalf. `meta` says whose, from the server's own state, so the event never has to carry an id:

- **`meta.sender()`** in a transition's effect is who sent the event the effect follows: the system, or a person with their claims. It is the same answer the guard and the action were given. A state's entry effect follows no event and has none.
- **`meta.session`** on a session machine carries the session's claims, as `meta.session.claims()`. A shared machine has no session.
- **`meta.key`** on a [machine with a key](/guides/shared-machines/#an-instance-per-key) is the key of the instance the effect runs for.

```ts
SAVE: {
  effect: async (ctx, _ev, meta): Promise<Events | null> => {
    const who = meta.sender()
    if (who.system || !who.claims) return null
    await saveNote(meta.key, who.claims.userId, ctx.draft)
    return { type: 'SAVED' }
  },
},
```

The completion an effect returns is sent by the system, whoever sent the event that started it.

## Load and command roles

The two effect positions carry different lifetime contracts:

- **Entry effects are for waiting that decides what happens next**: a state that loads its data, or a `saving` state that asks the database whether it takes a form. The machine shows it is waiting, because it is in the state. If a process dies while one is in flight, the next restore of that state re-invokes it (same `effectId`), so the machine recovers instead of waiting forever for a completion that died with another process. So an entry effect's work must be safe to repeat: a read, or a write keyed by an id the transition made in its `do`, or by `meta.effectId`. Leaving the state aborts `meta.signal`, so pass it to `fetch` and the wasted request stops at the source.
- **Transition effects are for work after a change already made**: writing a row after the machine has changed it, sending an email. They run at most once, and are never re-invoked or aborted, so one is lost if the process dies mid-flight. Their completion repairs or reports, and does not decide what the person sees next.

**Announce a database write from the completion that confirms it.** A flow acts on a fact as soon as it is announced. A fact announced on the transition that starts the write tells the rest of the app about a row the database may still refuse.

**A page whose event has an outcome that arrives later must be live.** An event's answer says whether the machine took it. What an effect finds out is a later commit, and it reaches a page over the page's [live connection](/guides/realtime-sse/). `stator check` refuses a page that is not `// @stator live` when it can send an event that enters a state with an entry effect. In dev, a `navigate` that finds no live connection for the page that asked is reported in the terminal.

## Who owns the clock

`after` timers re-arm on restore with elapsed credit (the deadline is when the state was entered plus the delay), so a restart does not kill a countdown. They are still not durable: a machine nobody touches again after a restart never re-arms. That makes them right for process housekeeping and wrong as the engine of periodic refresh. For "keep this data fresh while someone is looking at it", put the clock on the client. A visibility-aware interval that dispatches a refresh event is demand-aware by construction (hidden tab, no ticks), and the machine keeps the policy: a staleness guard decides whether a tick causes any work. Server-side machine activity does not refresh the session's TTL. Only real user requests do.

Data that every visitor shares has another home for its clock: a [shared machine](/guides/shared-machines/). Its timers fire on wall clock, with no session attached, which suits a cache that refreshes itself or a circuit breaker:

```ts
states: {
  fresh: {
    after: [{ delay: CACHE_TTL_MS, send: { type: 'EXPIRE' } }],
    on: { EXPIRE: { to: 'stale' } },
  },
  stale: {
    entry: async (): Promise<Events> => ({ type: 'REFRESHED', data: await fetchUpstream() }),
    on: { REFRESHED: { to: 'fresh', do: (ctx, ev) => { ctx.data = ev.data } } },
  },
},
```

On a [machine with a key](/guides/shared-machines/#how-long-an-instance-is-kept), an instance is kept while a live page that named it is open, and its `after` timers are cancelled when it is let go. Its own timers and its own effect completions do not keep it in memory, so a machine that fetches again on a timer stops when nobody is looking, with no clock in the browser.

The dev server enforces this. When it starts it runs a lint over the machine graph (`findPollLoops`) and warns about self-rescheduling poll loops on session machines: a state whose `after` timer sends an event that cycles back and re-arms it. That is server-side polling that would run for sessions nobody is watching. One-shot `after` rescues and shared-machine housekeeping clocks are not flagged.

## What effects are not

Effects are not durable. If the process dies mid-effect, a transition effect is lost and the machine stays in its pending state, so design those states so a person or a webhook can resolve them. An entry effect recovers by being re-invoked on the next restore. Durable, retried effects are deferred work.

Effects work the same way on [client islands](/guides/client-components/) (the effect runs in the browser, the completion feeds the local actor) and on [shared machines](/guides/shared-machines/).

## Converging completions

Effects are at-most-once but not exactly-once relative to each other: two overlapping restock effects may both complete. Design completion handlers to **converge**: set the level rather than add to it, use `Math.max`, and treat the completion as "the world is now X" rather than "apply delta Y". Converging handlers make racing effects harmless without any locking.
