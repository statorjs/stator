---
"stator-vscode": patch
---

The editor understands `Machine.at(key)` in `Stator.machines([…])`: it types the binding as that machine's instance, and reports a machine with a key that is named without one.
