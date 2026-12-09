---
'@statorjs/stator': minor
---

Upgrading to 3.1 resets persisted sessions once: the engine changed, so every session machine and every `persist: true` app machine starts fresh on the first deploy.
