import { defineMiddleware } from '../../../src/server/middleware.ts'

// An area middleware keeps out of shared caches by hand.
export default defineMiddleware([
  async (c, next) => {
    if (c.req.path.startsWith('/mw-no-store')) c.header('Cache-Control', 'private, no-store')
    await next()
  },
])
