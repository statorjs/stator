---
'@statorjs/stator': patch
---

A page or data route GET no longer overwrites an event that committed while it was running. The first GET to load a session machine saves it when its initial state has an entry effect or an `after` timer, and it did so without the session lock, after its render. An event sent in that window committed and was then replaced by the GET's older copy of the machine. A GET now loads a session's machines and saves a new one as one step under the session lock, before it renders. The lock is not held while the page renders, so a slow render or a `defer` does not hold up the session's events, and a GET that reads no session machine still takes no lock and writes nothing.
