import { defineMiddleware, securityHeaders, stator } from '@statorjs/stator/server'

/**
 * Nothing in the back office is public. A request without a signed-in
 * session is sent to the sign-in page before any route runs.
 *
 * Middleware runs ahead of the machines and cannot read one, so it asks the
 * session's claims, which the sign-in route sets. This decides who gets in
 * the door. What a signed-in person may change is decided by the editor
 * machine's guards.
 */
const OPEN = ['/login', '/auth/login', '/static/']

export default defineMiddleware([
  securityHeaders({ frameOptions: 'DENY' }),
  async (c, next) => {
    const path = new URL(c.req.url).pathname
    const open = OPEN.some((prefix) => path === prefix || (prefix.endsWith('/') && path.startsWith(prefix)))
    if (!open && !stator(c).claims()) return c.redirect('/login')
    await next()
  },
])
