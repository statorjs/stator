import type { MachineAt } from '../engine/index.ts'
import { requireCurrentRenderState } from '../server/render-context.ts'

/**
 * One instance of a machine with a key, for the page being rendered: what
 * `Stator.machines([Orders.at(orgId)])` compiles to, and what a route written
 * with `defineRoute` calls in its `render`. The route lists the machine in
 * `machines`, and names the instance here, where it knows the key.
 *
 * A key that does not fit the machine's schema ends the page as not found. A
 * visitor the machine's `access` rule refuses is handed the machine closed,
 * as for any machine: ask `request.canReach(machine)` before reading it.
 */
export function instanceAt<T = unknown>(at: MachineAt): T {
  const state = requireCurrentRenderState()
  if (!state.reach) {
    throw new Error(
      "stator: Machine.at(key) was named outside a route's render. A page names an instance in " +
        'its frontmatter, and server code sends to one with dispatch(Machine.at(key), event).',
    )
  }
  return state.reach(at) as T
}
