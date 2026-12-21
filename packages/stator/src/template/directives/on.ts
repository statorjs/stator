import { type EventDescriptor, isEventDescriptor } from '../../server/render-context.ts'
import { TEMPLATE_EVENTS } from '../../wire/template-events.ts'
import { type DirectiveInvocation, defineDirective, invoke } from './core.ts'

/** `on:click={() => cart.send(...)}` is a function that returns the
 *  descriptor. `on:submit={desk.submit(...)}` is the descriptor itself. */
type Handler = (() => EventDescriptor | undefined) | EventDescriptor

const onDirective = defineDirective<Handler | null | undefined>({
  name: 'on',
  apply({ modifier, arg, addAttribute }) {
    // A forwarded/optional handler may be absent — `on:click={onClick}` where the
    // caller passed no handler (Stator.forwarded returns undefined). Emit no
    // binding rather than crash on `arg()`.
    if (arg == null) return
    if (!(TEMPLATE_EVENTS as readonly string[]).includes(modifier)) {
      throw new Error(
        `stator: on:${modifier} is not an event a server template can bind. ` +
          `Supported: ${TEMPLATE_EVENTS.map((e) => `on:${e}`).join(', ')}. ` +
          `Handle any other event in a client island.`,
      )
    }
    const result = typeof arg === 'function' ? arg() : arg
    if (!isEventDescriptor(result)) {
      throw new Error(
        `stator: on('${modifier}', ...) handler must be exactly one machine.send(...) call. ` +
          `Multi-statement handlers and arbitrary side effects are not supported in the POC.`,
      )
    }
    if (result.form && modifier !== 'submit') {
      throw new Error(
        `stator: on:${modifier} was given ${result.machine}.submit('${result.event.type}'), which describes a form. ` +
          `Put it on the form's on:submit, or use send() here.`,
      )
    }
    addAttribute(`data-event-${modifier}`, JSON.stringify(result))
  },
})

export function on(
  modifier: string,
  handler: Handler | null | undefined,
): DirectiveInvocation<Handler | null | undefined> {
  return invoke(onDirective, modifier, handler)
}
