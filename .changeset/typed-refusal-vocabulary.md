---
'@statorjs/stator': minor
---

`refusals: {} as 'invalid' | 'full'` on `defineMachine` types a machine's refusal codes, checked in `refuse()` and in `refusal.code` on island, API-route and `dispatchToApp` results. Omitted, codes stay `string`.
