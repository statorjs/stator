---
"@statorjs/stator": major
---

A session is ended from outside it by a flow, and a session's id is no longer handed to app code.

```ts
import { defineFlow, endSessions } from '@statorjs/stator/server'

export const cutOff = defineFlow({
  from: Accounts,
  event: 'SUSPENDED',
  send: (suspended) => endSessions<Staff>({ staffId: suspended.staffId }),
})
```

- **`endSessions<Claims>({ field: value })`** ends every session whose claims hold those values. **`endSession(session)`** ends one, named by its `SessionRef`. Either takes effect only as something a flow's `send` returns, so a session is ended because a machine announced a fact. **Who may cause that is the machine's guard to say, and nothing else decides it. Write that guard.**
- **A session named is refused from that moment.** Its live pages are hung up at once. The rest are ended as they are next used or as a background search finds them, which gives way while the server is busy. `Sessions` announces `ended` for each as it is found.
- **A value is matched as it stands**: `'7'` is not `7`. The claims type is required, a match with no fields or an absent value throws, and a person who signs in again afterwards keeps the new session.
- **Removed: `sid` and `revokeSession`** on a route handler and on `stator(c)`, **`sessions.revoke`** on the app and in `boot.ts`, and **`sessionId`** on a presence entry. **`meta.session.id`** in an effect and **`session.id`** in `seed` are removed too. A session's id is its credential and stays inside the framework. `rotateSession()` returns nothing.
- **A session that gains claims is given a new id by the framework.** A session that arrived with a cookie, held no claims and is given some is rotated whether or not the route asks, so a cookie planted before a sign-in is worth nothing after it.
- **A request that finds its session ended is given a new cookie** with the response.

**To move a `revokeSession(id)` call:** have the machine that knows the reason emit a fact, and end the sessions in a flow that hears it. Record a `SessionRef` or a claim such as the account's id where the session id was recorded.
