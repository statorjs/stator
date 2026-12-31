import { defineFlow, Sessions, to } from '../../../../src/engine/flow.ts'
import Roll from '../machines/roll.ts'

export const noted = defineFlow({
  from: Sessions,
  event: 'claimsChanged',
  send: (_changed, { who }) =>
    to(Roll, { type: 'SEEN', user: who.claims<{ userId: string }>()?.userId ?? null }),
})
