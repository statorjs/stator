import { defineRoute } from '@statorjs/stator/server'
import CounterMachine from '../machines/counter.ts'
import page from '../templates/remote-page.stator'

export const GET = defineRoute({
  machines: [CounterMachine],
  render: ({ CounterMachine: counter }: any) => page({ counter }),
})
