---
"@statorjs/stator": patch
---

Closing an app cancels its `after` timers. `app.close()` used to leave them armed, so in a process that went on running, such as a test, a timer could still fire into a store that had stopped. A timer is not durable: a machine that is restored later arms it again with the time already served.
