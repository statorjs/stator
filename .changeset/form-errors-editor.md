---
'stator-vscode': patch
---

The bundled compiler accepts `error:for` and `error:form` on an element, so a template that uses them is no longer reported as using an unsupported directive. It also reads `enhance` on a `<form>`.
