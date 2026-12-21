---
'@statorjs/stator': minor
'stator-vscode': patch
---

A form says what happens once it is accepted. `<p role="status" done:form>Saved.</p>` marks an element the page shows when the form's event commits, or its route answers for a form posted with `data-stator-enhance`. It renders hidden with the author's text in it and is hidden again when the form is next submitted. `machine.submit` takes `to`, a path on this site the page goes to once the event commits (`desk.submit('UPDATE', { id }, { to: '/' })`), for a form whose page has nothing more to show. It must start with one `/`. A refused form does neither.
