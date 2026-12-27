---
"@statorjs/stator": major
---

A request body is limited to 1 MiB by default. A route that takes more sets `maxBodyBytes` on its `defineApiRoute`, and `requests.maxBodyBytes` in `stator.config.ts` sets the project's own, with `Infinity` for no limit. A body over the limit is answered `413`, as it was when a limit was set. The warning 3.x logged for a large body with no limit is gone, since there is always a limit. `/__events` keeps its own, `events.maxBytes`.

`zod` is no longer a dependency of the framework, which stopped importing it in 3.2. An app that imported `zod` without declaring it now needs it in its own `package.json`.
