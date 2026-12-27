import { defineDataRoute } from '@statorjs/stator/server'
import { listPosts } from '../lib/db.ts'
import { renderAtom } from '../lib/feed.ts'

export const GET = defineDataRoute({
  handler: () => renderAtom(listPosts()),
})
