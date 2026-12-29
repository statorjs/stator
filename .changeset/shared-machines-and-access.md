---
"@statorjs/stator": major
---

An app machine is now a shared machine, it says who may reach it from a browser, and a browser it lets in can send it events.

- **`lifecycle: 'app'` is `lifecycle: 'shared'`.** A machine that still says `'app'` throws when it is defined and says what to write.
- **`access` says who reaches a shared machine.** `access: (claims) => claims?.role === 'staff'` is given the claims of the session asking, or `undefined` for a visitor with none. It gates a page or data route that reads the machine, a live connection to such a page, and an event sent to the machine by a browser or by a route for a person. A session it refuses gets a `403`.
- **A shared machine with no `access` is reached by no browser.** A machine a page shows to everyone writes `access: () => true`. Until it does, the page that reads it answers `403`, so every app machine shown on a page needs the line.
- **A browser sends events to a shared machine it may reach.** `machine.send(…)` in a template and `dispatch(Machine, …)` in an island work as they do for a session machine, with patches in the answer and fan-out to every other page that reads the machine. Any event not marked `serverOnly` is open to a session the rule lets in, so mark each event only server code sends. `stator dev` lists the events a timer or a subscription sends that a browser could send too.
- **A route's `dispatch(Machine, event)` reaches a shared machine.** It sends for the person whose request it is, so `access` is asked, and a refused dispatch answers the request with a `403`. `{ as: system }` is the app's own authority and is not asked.
- **Server code is not asked.** `boot`, effects, timers, subscriptions and `dispatchToApp` act as the app itself.
- **A page asks before it reads.** `Stator.request.canReach(machine)`, and `request.canReach(machine)` in a data route, says whether this visitor may reach a machine. A machine whose rule reads the claims cannot be read until the route has asked: a `read`, a `send` or a property of it before the question is a type error in the editor and in `stator check`. A page for guests and members alike names a members' machine for both, asks in its frontmatter, and reads it only where the answer is yes.
- **A file named for a status is the app's page for it.** `routes/403.stator`, `routes/410.stator` and `routes/503.stator` are shown when a page answers with that status, as `404.stator` is for 404, and the nearest one above the path wins. A page that reads a machine its visitor may not reach answers 403, so `403.stator` is what that visitor sees, and it can redirect to sign-in. A file named for a status from 400 to 599 is no longer a page at its own path.
- **A page that throws is shown `routes/500.stator`**, which reads what was thrown from `Stator.request.error`. With no such file the answer is the plain 500 it was.
- **`Stator.request` is typed** as the route's request. It was `any`, so a mistake such as `Stator.request.query.get('q')` is now an error: `query` is a plain object.
- A rule that takes no argument reads no claims, so a page of machines open to anyone keeps its derived `Cache-Control`.
- The `BrowserEventOf` refusal type `AppMachineSendRefused` is `SharedMachineClosed`, and applies only to a shared machine with no `access`.
