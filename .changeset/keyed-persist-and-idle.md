---
"@statorjs/stator": minor
---

An instance of a machine with a key is kept while it is needed, and `persist` works for one.

- **`persist: true` on a machine with a key** saves each instance under its own id and reads it back when the instance is next reached, in this process or a later one.
- **An instance nobody needs is let go.** It is needed while a live page that named it is open and while one of its effects is running. A minute after it was last reached it leaves memory and its timers are cancelled. Its own timers firing and its own effects finishing are not a reach, so a machine that polls on a timer stops when nobody needs it. `idle` sets the time in milliseconds.
- **The next reach brings it back**, from its snapshot with `persist` and from `load` otherwise. A machine with neither keeps its instances until the process ends.
- **At 10,000 instances** a machine lets go the one reached longest ago that nobody needs, and refuses a new key only when none can be let go.
