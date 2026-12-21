---
'@statorjs/stator': patch
---

A live page could end up showing a value the server had already moved past. When an event committed and its effect finished a few milliseconds later, the first patch travelled in the answer to the dispatch and the second over the live connection, and a browser could apply the second first. The page then applied the older patch on top of the newer one. Every message that belongs to a live connection now carries the connection it belongs to and its place in that connection's order (`stream` and `seq` on the envelope), on both channels, and the client applies them in that order, holding one that arrives early. A message that waits 5 seconds for one that never comes makes the page reconnect and resync. `dispatch()` resolves once its answer has been applied at its place. The fields are additive: a client that ignores them behaves as before.
