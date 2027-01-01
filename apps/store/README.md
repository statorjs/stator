# Plimsoll — the Stator reference app

The live demo at [demo.statorjs.dev](https://demo.statorjs.dev): a storefront exercising the current surface — `read()` as the one display primitive on both tiers, keyed lists with live item reads, a typed client island whose radio groups carry selection natively, machine-level line ops with guard refusals shadowed per state, session effects (fake payments with declines + idempotency), persisted shared inventory with app-plane restock effects, live stock over SSE, a gateway-guarded admin, and the production build/deploy path (`DEPLOY.md`).

This is a **reference app, not a starter** — it's ~3k lines of deliberate opinions. Read it to see how the pieces compose at scale; start projects from `create-stator`'s templates instead. That said, if you want to gut it:

```sh
pnpm create stator my-store --template github:statorjs/stator/apps/store
```

(Any repo path works as a template — this one just happens to be deployed.)

## Who is here

The header counts the visitors with a page open right now, and the home page shows the newest order. `flows/floor.ts` hears `Sessions` announce each live page opening and closing and tells `machines/floor.ts`, which keeps a count by session in memory. A visitor with two pages open is counted once, and a hidden tab is not counted. Nothing about a visitor is shown but that they are one of the number.

## Who decides the stock

Placing an order asks the inventory first. The cart announces what it wants held, a flow carries that to the inventory, and the inventory's own guard decides. The cart charges the card only when the answer comes back, and a declined charge gives the items back. Two shoppers after the last pair are answered one after the other, by the machine that owns the count.

The cart also reads the stock as a peer, to stop a shopper adding more than there is and to turn away an order that plainly cannot be filled. That read is a courtesy and not the decision. `flows/orders.ts` has the four flows, and `tests/wire.test.ts` places orders through the whole app.

## What this demo leaves out

**The stock and the order log are kept in machines, with `persist: true`, and there is no database.** That suits a public demo that is reset every night. It is not how to keep an order: a saved snapshot is discarded when the machine's code changes, so a deploy that touched `inventory.ts` would reset the stock. Items held for a charge that never settles, because the process stopped, stay held until the nightly reset.

A real shop keeps orders and stock in tables, written by effects and read back by `load`, and confirms a payment with the processor's webhook. [Payments confirmed by a webhook](https://docs.statorjs.dev/recipes/payments-with-a-webhook/) builds that.
