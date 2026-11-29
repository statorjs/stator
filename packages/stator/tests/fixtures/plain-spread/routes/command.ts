import { defineApiRoute } from '../../../../src/server/routing.ts'
import Copy from '../machines/copy.ts'

const command = defineApiRoute({ machines: [Copy], handler: () => new Response('ran') })

export const POST = { ...command }
