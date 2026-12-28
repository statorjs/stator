import { defineConfig } from '@statorjs/stator/config'
import { sharedStore, sessionStore } from '@statorjs/stator/server'

export default defineConfig({
  // Redis when REDIS_URL is set, in-memory otherwise, so dev and CI need no
  // Redis. Without it, the roster is lost when the server restarts.
  persistence: {
    // The roster: RosterMachine is a shared machine with `persist: true`.
    shared: sharedStore({ redisUrl: process.env.REDIS_URL }),
    session: sessionStore({ redisUrl: process.env.REDIS_URL }),
  },
})
