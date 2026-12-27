import { defineDataRoute } from '@statorjs/stator/server'
import { instanceId } from '../lib/instance.ts'

export const GET = defineDataRoute({
  handler: () => ({ id: instanceId }),
})
