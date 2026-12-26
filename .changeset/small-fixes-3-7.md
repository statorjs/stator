---
"@statorjs/stator": patch
---

Four small fixes.

- `<fieldset>` takes `disabled`, `form` and `name`. They were missing from its attribute type, so disabling a whole form for a viewer failed `stator check`.
- `stator test` passes Node's flags through. `stator test --test-name-pattern=saves` and `--watch` were dropped before they reached the runner, and only file paths arrived.
- `createDevApp` honours `sessions.cookie.sameSite`. The dev server always set the session cookie `Lax`, so a `Strict` policy could be tried only in production.
- A use of `Stator` on its own in a frontmatter fence, such as `const { response } = Stator`, is a compile error at its line. It compiled before and threw `Stator is not defined` on the first request.
