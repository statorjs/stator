---
"@statorjs/stator": major
---

Every refusal says who refused. `Refusal.source` is required in the type, and has a third value: `'route'`, for a command route's handler that refuses on its own account.

A handler writes no `source`. A refusal it returns with none goes out as `source: 'route'`, and one it passes on from `dispatch` keeps the `'schema'` or `'guard'` it came with. `ApiRouteEnvelope`'s refusal is typed `HandlerRefusal`, where `source` is optional, so existing handlers compile as they are.

A `Refusal` written by hand elsewhere, such as a test's fixture or a mocked response, now needs a `source`.
