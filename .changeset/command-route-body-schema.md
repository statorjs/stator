---
'@statorjs/stator': minor
---

A command route can declare a `body` schema. `defineApiRoute({ body })` takes any Standard Schema, reads the request body as JSON or as a form, and checks it before the handler runs. The handler reads the schema's output as `request.body`, typed from the schema. A body that fails is answered `422` in the shape `/__events` refuses with, a body that is JSON or a form and cannot be read is answered `400`, and any other content type is answered `415`. The handler runs for none of them. A route with no `body` behaves as before.
