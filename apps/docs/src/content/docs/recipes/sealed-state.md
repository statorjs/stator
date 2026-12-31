---
title: Signed cookies & sealed state
description: "Hand short-lived state to the browser and trust it when it comes back (the OAuth state/PKCE handshake, a magic-link token, a WebAuthn challenge) with a signed cookie instead of server storage."
sidebar:
  order: 9
---

Some sign-in steps need to park a small piece of state in the browser and trust it on the way back, without a database row for every attempt in flight. The OAuth `state` parameter (CSRF protection for the provider handshake), a PKCE verifier, a magic-link token, a WebAuthn challenge: you mint it, hand it to the client, and when the client returns it you need to know that you minted it and nobody changed it.

A plain cookie cannot do that, because anyone can set or edit one. A **signed cookie** can: it carries a tamper-evident signature over the value, keyed by an app secret. The client can still read the value (signing is not encryption), but it cannot forge one that verifies.

## The secret

Signed cookies use the app's secret, the same one that signs the session cookie. An app does not start in production without it: set `STATOR_SECRET` in the environment where the app runs (it is loaded from [`.env` / `.env.local`](/guides/production/) on your machine), or `secret` in `stator.config.ts`:

```ts
// stator.config.ts
export default defineConfig({
  secret: process.env.STATOR_SECRET, // a long random string, kept out of source
})
```

`stator secret` prints a new one. The dev server makes its own and keeps it in `.stator/dev-secret`, so there is nothing to set while building.

## The pattern: seal before the redirect, verify on the callback

The OAuth `state` handshake is the standard shape: two handlers and one signed cookie. The first is a command route the sign-in form posts to:

```ts title="routes/auth/oauth-start.ts"
// mint state, seal it, redirect to the provider
import { randomBytes } from 'node:crypto'
import { defineApiRoute } from '@statorjs/stator/server'

export const POST = defineApiRoute({
  handler: async (_request, { cookies }) => {
    const state = randomBytes(16).toString('hex')
    await cookies.setSigned('oauth_state', state, { httpOnly: true, path: '/', maxAge: 600 })
    const url = `https://provider.example/authorize?client_id=…&state=${state}`
    return { directives: [{ type: 'navigate', to: url }] }
  },
})
```

The provider sends the browser back with a `GET`. A `GET` route is a page or a read-only data route, and neither writes a cookie or a session, so the callback is handled in [`middleware.ts`](/guides/middleware/), which runs before any route and has the same cookie jar:

```ts title="middleware.ts"
// the provider redirects back with ?state=…
import { defineMiddleware, stator } from '@statorjs/stator/server'

export default defineMiddleware([
  async (c, next) => {
    if (c.req.path !== '/auth/oauth-callback') return next()

    const { cookies, setClaims } = stator(c)
    const expected = await cookies.getSigned('oauth_state') // undefined if absent OR tampered
    cookies.delete('oauth_state', { path: '/' }) // single-use — clear it either way
    if (!expected || c.req.query('state') !== expected) {
      return c.redirect('/login?error=bad-state')
    }

    // state verified — now exchange the code and load the user.
    const user = await exchangeCode(c.req.query('code'))
    // Claims establish the session. A flow that hears them change tells the
    // session's machine who signed in.
    setClaims({ userId: user.id, role: user.role })
    return c.redirect('/')
  },
])
```

A session that gains claims is moved to a new id by the framework, so a cookie planted before the handshake is worth nothing after it. The flow that hears `claimsChanged` is the one in [the authentication recipe](/recipes/authentication/#with-an-async-database-the-route-verifies).

`getSigned` returns `undefined` for a missing cookie and for one whose signature does not verify, whether the value was tampered with or signed with a secret you have since rotated. There is no "present but invalid" case to handle, so the check above is a plain truthiness test.

## Seal a nonce, not a secret

Signing is tamper evidence, not encryption, and the client can read the value. Put a random nonce in the cookie and keep the sensitive mapping on the server instead of sealing sensitive data. The OAuth `state` above is this: a random token whose only job is to match on return. A magic-link or WebAuthn handshake has the same shape: seal a random challenge, and look up what it maps to when it comes back.

## Or keep the state on the server

Sealing is a convenience, not a requirement. The alternative is **server-stored state**: write the short-lived value to your own storage under an opaque random id, put only that id in a plain cookie, and look it up on return. That trades a cookie the browser carries for a storage write. Pick sealing when you'd rather not manage state server-side, and storage when the value has to be withdrawn before it expires.

This pattern is the framework side of third-party auth. Stator gives you [claims and session lifecycle](/recipes/authentication/) plus sealed state, and your auth library owns the provider, the token exchange and the user store.
