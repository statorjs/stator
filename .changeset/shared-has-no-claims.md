---
"@statorjs/stator": major
---

Calling `claims()` in a shared machine's guard is a type error.

A shared machine belongs to no session, so `claims()` there always returned `undefined`, and a guard written with it refused everyone. Read `sender()`, which says who sent the event and carries that person's claims. A session machine's guard is unchanged.
