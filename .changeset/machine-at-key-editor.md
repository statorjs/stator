---
"stator-vscode": patch
---

The editor understands `Stator.machines((request) => [...])` and `Machine.at(key)` inside it: it types each binding as that machine's instance, and reports a machine with a key that is named without one.
