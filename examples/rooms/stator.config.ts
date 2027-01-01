import { defineConfig } from '@statorjs/stator/config'
import { sessionStore } from '@statorjs/stator/server'

export default defineConfig({
  persistence: {
    session: sessionStore({ redisUrl: process.env.REDIS_URL }),
  },
})
