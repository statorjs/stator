---
"@statorjs/stator": minor
---

A transition can send the page that asked somewhere: `navigate: '/thanks'`, or a function of the context and the event.

- **The page whose event led to the transition is the one that goes.** For the event it sent, the answer carries the navigation. For an effect that event started, the page is sent on over its live connection when the effect completes, however many effects it took.
- **Nothing else moves.** Other pages reading a shared machine are patched and stay. An event with no page behind it moves nobody, and neither does a completion that arrives after the page has gone.
- A route's `dispatch` and `createActor(...).send()` report it as `navigate` on their result.
