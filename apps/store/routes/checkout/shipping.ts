import { defineApiRoute } from '@statorjs/stator/server'
import CartMachine from '../../machines/cart.ts'

export const POST = defineApiRoute({
  machines: [CartMachine],
  handler: async (request, { dispatch }) => {
    const form = await request.formData()
    const result = await dispatch(CartMachine, {
      type: 'SET_SHIPPING',
      address: String(form.get('address') ?? ''),
      port: String(form.get('port') ?? ''),
    })
    return {
      directives: [
        { type: 'navigate', to: result.committed ? '/checkout' : '/checkout?refused=shipping' },
      ],
    }
  },
})
