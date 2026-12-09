---
'@statorjs/stator': patch
---

An event named after an `Object.prototype` member (`constructor`, `toString`, `__proto__`) is handled only when the machine declares it. It was committed and persisted as if handled.
