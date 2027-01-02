---
"@statorjs/stator": minor
---

`stator check` refuses a page that is not `// @stator live` when it can send an event that enters a state with an entry effect. What the effect finds out arrives later, over the live connection, so such a page would go on showing the wait until it is loaded again. In dev, a `navigate` that finds no live connection for the page that asked is reported in the terminal, naming the machine and the event.
