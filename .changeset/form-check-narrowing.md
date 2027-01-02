---
"@statorjs/stator": patch
---

A form bound with `machine.submit(...)` inside a branch that narrows a prop, as in `{editor ? <form on:submit={editor.submit('SAVE')}>…</form> : null}`, is checked with the prop narrowed. The check used to be made outside the branch, so it reported the prop as possibly undefined.
