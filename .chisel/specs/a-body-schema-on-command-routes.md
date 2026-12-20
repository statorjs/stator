---
title: A body schema on command routes
status: shipped
created: 2026-12-19
updated: 2026-12-20
area: server
---

## What and Why

A command route reads its own body. `request.json()` gives `unknown`, and every handler that takes outside data either checks it by hand or passes it on unchecked. An event already has a schema at its door (`events()`), with one refusal shape for a payload that fails. A command route has none (`server/routing.ts`, `DefineApiRouteConfig`).

This is the 3.3 release of [`implementation-plan-keyed-collections-one-each-and-families`](./implementation-plan-keyed-collections-one-each-and-families.md): `defineApiRoute({ body })` takes a Standard Schema, and the handler gets its output.

## Success Criteria

- A route with `body` gets `request.body`, typed as the schema's output. A route without it has no `body` on its request.
- JSON and form bodies are both checked.
- A body that fails is answered 422 with the envelope `/__events` refuses with, and the handler does not run.
- A body that is JSON or a form and cannot be read is answered 400. Any other content type, or none, is answered 415.
- A 422 for a body that failed its schema is logged at debug, as a refusal from `/__events` is.
- A route with no `body` behaves as before, and no session is reset.

## Approach

- `body` is a `StandardSchemaV1`. A value that is not one throws where the route is defined.
- The body is read and checked in `runApiRoute`, before the session lock and before any machine is loaded, so a body that fails changes nothing.
- The content type decides the reading. `application/json` and any `+json` type are read as JSON. `application/x-www-form-urlencoded` and `multipart/form-data` are read as a form. Anything else is a 415.
- A form becomes an object: a name sent once is its value, and a name sent more than once is the list of its values. A file stays a `File`.
- The 422 body is `{ patches: [], directives: [], committed: false, refusal }`, and `refusal` is built by the function the event door uses (`schemaRefusal` in `server/validate-event.ts`), so the two cannot drift.
- The body is read once. On a route with `body`, `json()` answers with the parsed JSON and `formData()` with the form. `text()` and `arrayBuffer()` reject and name `request.body`.
- A body over `maxBodyBytes` is still a 413.
- The handler's request is `CommandRequest<TBody>`: `RouteRequest` when no schema is declared, and `RouteRequest & { body }` when one is.

## Out of scope

- An output schema on a data route. The plan parks it until core has a consumer for it.
- Re-rendering a page with its errors after a form posted without JavaScript. Such a route leaves `body` off and checks in its handler.
- Schemas for `params` and `query`.

## Alternatives Considered

- **The body as a third argument of the handler.** Rejected: the request is where a handler already looks for its body.
- **JSON alone.** Rejected: a form post is the usual way a Stator page reaches a command route.
- **422 for JSON that does not parse.** Rejected: nothing was checked against the schema, and a caller should be able to tell a broken request from a refused one.
- **400 for another content type.** Rejected: the request is well formed and its media type is what the route cannot take, which is what 415 says.
- **Every 422 from a command route logged at debug.** Rejected: a 422 a handler returns is the handler's decision and may be a fault worth seeing. Only the framework's own refusal is known to be a caller's mistake.
- **Reading a clone of the request, so every reader still works.** Rejected: the body would be held twice, and the size limit counts the request the route was handed.

## Open Questions

None.

## Implementation Notes

Implemented 2026-12-19 on `feat/command-route-body-schema`. Tests: `tests/body-schema.test.ts` and `tests/body-schema.test-d.ts`. Docs: the command route guide and the server reference.
