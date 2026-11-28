---
'@statorjs/stator': patch
---

An island component kept under `routes/` no longer crashes `stator start`. Route discovery imported the build's browser entry for it in Node; it now skips `*.stator.client.ts`, so the built app serves the page as dev does.
