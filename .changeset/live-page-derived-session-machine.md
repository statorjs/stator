---
'@statorjs/stator': patch
---

A live page that shows only a machine whose selectors read another session machine is patched when that other machine changes. The page's connection kept the machine it did not bind as it was when the page connected, so the derived selector answered with the old value and no patch was sent until a reload.
