---
title: Where a write goes
description: "Every change is an event to the machine that decides it. Which machine that is depends on whose data it is and what has the last word."
sidebar:
  order: 12.5
---

Every change is an event sent to the machine that decides it. Which machine that is depends on whose data it is, and on what has the last word.

| The change | Decided by | Send it to |
| --- | --- | --- |
| This visitor's own, such as a cart | their session machine | that machine |
| Shared, and the machine decides at once, such as a vote | the shared machine's guard | the shared machine |
| Shared, and the database decides, such as a customer record | the acting person's session machine, then the database | that person's session machine |
| From outside the app, such as a payment webhook | a route that checks the caller | the route, which dispatches |

## The machine decides at once

A vote in a room is the room's to count. The page sends `VOTE` straight to the shared machine, and its guard reads who sent it from [`sender()`](/reference/machine/#reading-who-sent-the-event). The `rooms` and `live-poll` examples work this way. A page asks the machine what it holds about the person looking by passing `Stator.request.session` to a selector.

## The database decides

Whether an email is taken, or whether a row changed since the form was opened, is the database's to say. The person acting has their own session machine for it, and the shared machine is only the copy everyone reads:

1. The page sends `SAVE` to the person's machine. Its guard checks what it can from the claims and from the shared copy, which it reads through [`peers`](/guides/shared-machines/).
2. The machine enters `saving`. The state's entry effect asks the database.
3. The completion moves it on. `SAVED` announces what the database took, and a [flow](/guides/flows/) brings it to the shared copy, so every open page follows. `SAVE_REFUSED` keeps the reason for this person's form to show.

- **One person's wait holds nobody else.** Each person's machine is their own, so another person's save goes straight through.
- **A machine per role keeps roles apart.** An `access` rule on a session machine decides who is handed it: `access: (claims) => claims?.role === 'admin'`. A viewer's session never has the admin's machine, so it has no events to send there.
- **The database is the last word.** A guard reads copies, the claims and the shared list, and a copy can be stale. The write checks again: a version the edit was made from, a transaction that asks whether the person is still an admin, or row-level security.
- **The page is live.** The answer to `SAVE` says the machine took it. What the database said arrives later, over the [live connection](/guides/realtime-sse/), and `stator check` refuses a page that waits without one.

The `backoffice` example works this way for customers and for staff, and [Authorization with a database](/recipes/authorization-with-a-database/) walks through it.

## From outside the app

A [command route](/guides/api-routes/) is for a caller that is not a page: a webhook, another service, a file upload. It checks the caller, as a signature or a token, and dispatches to the machine that decides. It is not a second place for a page's writes to go.
