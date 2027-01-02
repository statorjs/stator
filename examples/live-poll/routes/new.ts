import { defineApiRoute } from '@statorjs/stator/server'
import PollsMachine from '../machines/polls.ts'

/** POST half of /new — merges with new.stator's GET at the same URL.
 *  Parses the form, sends CREATE_POLL to the polls, returns a navigate
 *  directive. A form
 *  the browser's own validation would have stopped goes back to the page,
 *  which says what was missing. */
export const POST = defineApiRoute({
  machines: [PollsMachine],
  handler: async (request, { dispatch }) => {
    const form = await request.formData()
    const question = String(form.get('question') ?? '').trim()
    const options = form
      .getAll('option')
      .map((v) => String(v).trim())
      .filter((o) => o.length > 0)

    if (!question || options.length < 2) {
      return {
        directives: [{ type: 'navigate', to: '/new?error=missing' }],
      }
    }

    await dispatch(PollsMachine, {
      type: 'CREATE_POLL',
      question,
      options,
    })

    return {
      directives: [{ type: 'navigate', to: '/' }],
    }
  },
})
