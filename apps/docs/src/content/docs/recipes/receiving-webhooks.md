---
title: Receiving webhooks
description: "A webhook is a signed, session-less, at-least-once POST. Verify it, dispatch it to a shared machine, and let a guard make duplicate delivery a no-op."
sidebar:
  order: 7
---

A webhook — Stripe telling you a payment cleared, GitHub telling you a branch pushed — is a server-to-server `POST`. It arrives with **no browser and no session cookie**, and providers deliver *at least once*, so the same event can land twice. Two jobs follow from that: prove the request is real, then process it exactly once.

## Where a webhook lands: a shared machine

[Session machines are addressed by the browser's cookie](/recipes/authentication/) — they *are* the sender's identity. A webhook has no session, so it has no session machine to route into. Its home is a **shared-lifecycle machine**: shared across all sessions, long-lived, the place cross-cutting state (billing, inventory, audit) lives.

A route's `dispatch` sends for the person whose request it is, and a shared machine's `access` rule is asked about them. A webhook is nobody. Once the handler has checked the signature, the event is the app's own, and the route says so with `{ as: system }`:

```ts
// routes/webhooks/stripe.ts
import { defineApiRoute, system } from '@statorjs/stator/server'
import { verifySignature } from '../../lib/webhook.ts'
import BillingMachine from '../../machines/billing.ts'

export const POST = defineApiRoute({
  handler: async (request, { dispatch }) => {
    const body = await request.text()              // raw body — needed to verify the signature
    const sig = request.headers.get('stripe-signature')
    if (!verifySignature(body, sig, process.env.WEBHOOK_SECRET!)) {
      return new Response('bad signature', { status: 400 })
    }

    const event = JSON.parse(body)
    const { committed, refusal } = await dispatch(
      BillingMachine,
      {
        type: 'PAYMENT_EVENT',
        deliveryId: event.id,                      // the provider's unique event id
        kind: event.type,
        data: event.data,
      },
      { as: system },                              // the signature is checked: this is the app's own event
    )

    // 200 whether we processed it or the guard refused a duplicate — either
    // way, don't make the provider retry.
    const outcome = committed ? 'processed' : refusal?.code === 'duplicate' ? 'duplicate' : 'ignored'
    return new Response(outcome, { status: 200 })
  },
})
```

`{ as: system }` is the whole of the webhook's authority, so **the signature check above it is the guard**. A route that passes `{ as: system }` without first proving the request is real hands the app's authority to anyone who can reach the URL.

`dispatch` checks the payload against the event's schema before the machine sees it, so declare what a delivery must contain. The event is `serverOnly`, since no browser sends it, and it takes a schema because its payload comes from outside your process:

```ts
// machines/billing.ts
import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import * as v from 'valibot'

export default defineMachine({
  name: 'BillingMachine',
  lifecycle: 'shared',
  // No `access`: no browser reaches this machine. Add a rule when a page shows it.
  events: events({
    PAYMENT_EVENT: serverOnly(
      v.object({ deliveryId: v.string(), kind: v.string(), data: v.looseObject({}) }),
    ),
  }),
  // …
})
```

Code that holds the app object and has no request, such as a cron job beside `createApp`, sends the same event with `app.dispatch(BillingMachine, event)`.

A body that does not match comes back `{ committed: false, refusal: { code: 'invalid', source: 'schema', issues } }` and the machine is untouched.

## Prove it's real: verify the signature

The framework's cookie and CSRF defenses guard *browser* requests. A cookieless server-to-server caller sails past them — so the trust has to come from the payload itself. Every provider signs the body with a shared secret. Verify it before you dispatch, in constant time.

```ts
// lib/webhook.ts
import { createHmac, timingSafeEqual } from 'node:crypto'

export function verifySignature(body: string, header: string | null, secret: string) {
  if (!header) return false
  const expected = createHmac('sha256', secret).update(body).digest('hex')
  const a = Buffer.from(expected)
  const b = Buffer.from(header)
  return a.length === b.length && timingSafeEqual(a, b)
}
```

This is the [same "prove itself or grant nothing" rule](/recipes/authentication/) the auth recipe bans forgeable events with — a webhook proves itself with a signature, or it gets nothing.

## Process exactly once: a guard makes duplicates a no-op

At-least-once delivery means duplicates are normal, not exceptional. Stator has **no built-in dedupe** for server dispatch — and it doesn't need one, because idempotency is a guard. Keep the delivery ids you've processed and drop anything you've seen:

```ts
// machines/billing.ts
refusals: {} as 'duplicate',
// …
PAYMENT_EVENT: {
  when: (ctx, ev, { refuse }) =>
    !ctx.processed.includes(ev.deliveryId) || refuse('duplicate'),   // seen it? say so.
  do: (ctx, ev) => {
    ctx.processed.push(ev.deliveryId)
    applyPayment(ctx, ev)
  },
},
```

A duplicate hits the guard, which refuses it by name, and *does not transition* — so `dispatch` returns `{ committed: false, refusal: { code: 'duplicate' } }`. That code is what the route reads to tell "processed" from "already handled", and `refusals:` on the machine makes a misspelled code a compile error.

:::note[The refusal code is your idempotency signal]
`{ committed: true }` means the event moved the machine. `refusal.code === 'duplicate'` means the guard recognised a delivery it has seen. Reading the code rather than `committed: false` keeps a duplicate apart from any other reason the machine might decline (a state that does not handle the event, a second guard added later). Same 200 either way, because the provider's job is done in both cases.
:::

## Answer fast, work in effects

Providers time out and retry a slow endpoint. Do the *decision* synchronously (verify, dedupe, record) and push slow work — charging, emailing, calling another API — into a transition **effect**, which runs after the response is on its way. The route acknowledges in milliseconds and the real work happens off the request path.

## In production you'd add

- **Per-provider signature schemes.** Stripe signs a timestamped payload with a replay window, GitHub uses `X-Hub-Signature-256`, others differ. Verify to the provider's spec, and reject stale timestamps to close replay.
- **A bounded, durable processed-id store.** `ctx.processed` as an ever-growing array is the exact [context cliff](/recipes/where-data-lives/) this framework warns about — it's cloned and re-serialized on every event. Cap it to a recent window, or key a table in real storage and dedupe with a guard that reads it.
- **A small body limit.** A request body is limited to 1 MiB by default. Provider payloads are a few kilobytes, so `maxBodyBytes: 64 * 1024` on the webhook route refuses anything else with a 413 before your signature check reads it.
- **A dead-letter path** for events whose processing effect fails, so a bad payload doesn't silently vanish.
