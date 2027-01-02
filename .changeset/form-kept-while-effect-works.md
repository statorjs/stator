---
"@statorjs/stator": minor
---

A form whose event starts an effect is not reset when the event commits. The answer to the event carries `started: true`, and the page runtime keeps what was typed, since what the effect finds out may still refuse it. A form that waits on a database no longer needs `{ reset: false }`.
