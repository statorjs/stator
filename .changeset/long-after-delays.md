---
'@statorjs/stator': patch
---

An `after` delay longer than about 24.8 days fires at its deadline. Node clamped it to 1 ms, so a 30-day timer fired at once.
