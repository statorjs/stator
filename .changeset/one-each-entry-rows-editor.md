---
"stator-vscode": patch
---

The bundled compiler leaves the reads of a keyed list's row as written, so a row read in a component, an arm or a nested list is no longer reported as misplaced.
