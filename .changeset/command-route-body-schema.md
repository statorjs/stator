---
'@statorjs/stator': minor
---

A command route can declare a `body` schema. `defineApiRoute({ body })` takes any Standard Schema, reads the request body as JSON or as a form, and checks it before the handler runs. The handler reads the schema's output as `request.body`, typed from the schema. A body that fails is answered `422` in the shape `/__events` refuses with, and a body that cannot be read as JSON or as a form is answered `400`. The handler runs for neither. A route with no `body` behaves as before.
