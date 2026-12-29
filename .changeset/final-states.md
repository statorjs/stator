---
"@statorjs/stator": major
---

A state of a machine with a key can be `final`, which finishes the instance that enters it.

- **`final: true` on a state** deletes the instance's saved snapshot and lets the instance go as soon as no live page that named it is open. The next reach of that key starts a new instance, from `load` when the machine has one.
- **A `SharedStore` you wrote yourself needs `deleteAppMachine(name)`.** The stores that ship with Stator have it.
