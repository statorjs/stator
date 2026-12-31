---
"@statorjs/stator": minor
---

An app says its claims type once, and reading claims needs no type written at the call.

```ts
declare module '@statorjs/stator/machine' {
  interface Register {
    claims: { userId: string; role: 'admin' | 'member' }
  }
}
```

- **Typed from the registration:** `sender()` in a guard, an action and an effect, a flow's `who.claims()`, `request.claims()`, `stator(c).claims()`, `session.claims()` in `seed`, and `setClaims`, which is checked against it.
- **`endSessions({ … })` needs no type argument** once claims are registered. Its fields are checked against the registered type.
- **An `access` rule still writes the type on its parameter.** A rule written for a type other than the registered one is a type error.
- **A library does not register.** There is one registration in a project, and a package that ships machines names the type at the call.

Nothing changes for an app that registers nothing: claims are `unknown` until a call names a type, as before.
