import { defineDataRoute } from '@statorjs/stator/server'
import { listPosts } from '../lib/db.ts'
import { renderJsonFeed } from '../lib/feed.ts'

export const GET = defineDataRoute({
  handler: () => renderJsonFeed(listPosts()),
})
