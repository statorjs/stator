---
'@statorjs/stator': patch
---

An API route handler that throws its own error after its body passed the limit still answers 413, and that error is now logged as a warning. It was dropped.
