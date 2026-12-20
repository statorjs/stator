---
'@statorjs/stator': patch
---

A send settles the transition before it delivers emits. The action and the emit payloads run first, against a draft, so a throw from either leaves the machine as it was and counts no commit. The new state is then entered, its timers armed and its effects scheduled, and only then are emit listeners called.

This fixes two faults. A listener that sent an event back to the same machine found it between states, and the outer send then re-entered the wrong state: the state value, the `after` timers and the pending entry effect disagreed. And a listener or payload that threw left an app machine in its new state with no entry effect and no timers, for the life of the process.

A subscribing machine now runs after the emitting machine's effects are scheduled, where it used to run before.

This release resets every session once, as any change to the engine does.
