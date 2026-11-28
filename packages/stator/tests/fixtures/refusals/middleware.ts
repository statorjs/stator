import { defineMiddleware } from '../../../src/server/middleware.ts'

// Admission rows of the /__events status table: one page redirects an
// anonymous caller, one turns it away with a 401.
export default defineMiddleware([
  async (c, next) => {
    if (c.req.path === '/members' && !c.req.header('x-member')) return c.redirect('/desk')
    if (c.req.path === '/staff') return c.text('staff only', 401)
    await next()
  },
])
