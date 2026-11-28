---
title: 'A hand-set Cache-Control wins, and an Authorization request is never marked'
status: shipped
created: 2026-11-28
updated: 2026-11-28
area: server
---

## What and Why

The derived `Cache-Control` (layer 3 of the cacheable read path) said `public, max-age=0, s-maxage=60, stale-while-revalidate=300` in three places where it should have said nothing. Reported in the 2026-11 review as 01-H2.1, 01-H2.2 and 07-F1, and rechecked as still present on 2026-11-27:

- Middleware that set `Cache-Control: private, no-store` before `next()` had it overwritten on pages, and on data routes the handler's derived header won the merge in `withContextHeaders`. The config reference has always said a hand-set header wins.
- Middleware that gates on `c.req.header('authorization')` (Hono `basicAuth`, `bearerAuth`, `jwt`) is invisible to the proof, which tracks only `request.headers`, the cookie jar and `claims()`. The authorized 200 went out `public`, and RFC 9111 §3.5 lets a shared cache store an `Authorization` response that says `public`.
- The page path stopped at 2xx; the data-route copy stopped at 4xx, so a data route's 302 was marked `public`. The two copies of the rule had drifted.

Decided by the maintainer on 2026-11-27.

## Success Criteria

- A `Cache-Control` already on the response, from middleware or the handler, is never replaced by the derived one, on pages and data routes.
- A request that carries an `Authorization` header, empty or not, never gets a derived header.
- A data route's redirect is not marked. A 304 is still marked, as before, since its headers refresh the stored entry's lifetime.
- One function holds the rule for both paths.
- Every other derived-header case behaves as before.

## Approach

`deriveCacheControl(c, { caching, needsSession, status, headers, setsCookies })` in `packages/stator/src/server/response-context.ts` returns the header value or `undefined`. It carries the existing conditions (no session-machine read, no session use, claims read or request-input read, no route cookies, no route-set header) and adds three: the status is 2xx or 304, the request has no `Authorization`, and the context carries no `Cache-Control`. Middleware headers are private to the Hono context until a response is built through it, so the check builds a throwaway `c.newResponse(null, 200)` and reads that; reading `c.res` would create the context's response early, and Hono would then copy its headers over the route's. The page path (`server/http.ts`, `renderGetCandidate`) and the data-route path (`server/query-route.ts`, `applyDerivedCaching`) both call it.

Tests: `packages/stator/tests/derived-cache-rule.test.ts` with the fixture `tests/fixtures/derived-cache-rule/`.

## Not in this change

- Tracking every header or cookie read that middleware makes. Middleware that gates on a raw cookie or header sets `no-store` itself, and the first rule honours it. A `claims()` gate has withdrawn the proof since 3.0.4.
