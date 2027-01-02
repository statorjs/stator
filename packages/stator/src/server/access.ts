import type { Context } from 'hono'
import type { AnyMachineDef, InstanceKey } from '../engine/index.ts'
import { markClosed } from './closed.ts'
import { claimsNow, sessionUse } from './session.ts'

/**
 * Whether the session behind a request may reach a machine. A session machine
 * is its owner's, and with an `access` rule only an owner the rule lets in
 * reaches it. A shared machine is reached by those its rule lets in, and by
 * no browser when it has none.
 *
 * A rule that takes the claims makes the answer this visitor's own, so the
 * response is marked as having read them and is not cached for anyone else.
 * A rule that takes nothing (`() => true`) says the same to everyone and
 * reads nothing, so a page of open machines stays as cacheable as it was.
 */
export function mayReach(c: Context, def: AnyMachineDef, key?: InstanceKey): boolean {
  const rule = def.access
  if (!rule) return def.lifecycle === 'session'
  // A page that names an instance by key is this visitor's own answer.
  if (key !== undefined) sessionUse(c).varied = true
  if (rule.length === 0) return rule(undefined, key) === true
  sessionUse(c).claimsRead = true
  return rule(claimsNow(c)(), key) === true
}

/** What a browser is told when it may not reach a machine. The same words
 *  whether the machine has no rule or the rule said no, so the answer does
 *  not say which machines an app has behind a rule. */
export const NOT_REACHABLE = 'this session may not reach that machine'

/**
 * Thrown when a request reaches for a shared machine its session may not
 * reach: a page or a data route that reads it, and a route's `dispatch` that
 * sends to it for the person. Left alone it answers the request with a 403.
 * The message is for the server's log and names the machine.
 */
export class NotReachable extends Error {
  override readonly name = 'NotReachable'
  constructor(def: AnyMachineDef) {
    super(
      def.access
        ? `stator: machine "${def.name}": its access rule said no for this session.`
        : `stator: machine "${def.name}" has no access rule, so no browser reaches it. A ` +
            'page shows a shared machine, and a browser sends to one, only when it says who ' +
            'may: access: (claims) => …, or access: () => true for anyone.',
    )
  }
}

export function isNotReachable(err: unknown): err is NotReachable {
  return err instanceof NotReachable
}

/**
 * What a request is handed in place of a machine its session may not reach.
 * A route's machines are listed once for every visitor, so a page for guests
 * and members alike names a members' machine for both. Naming it costs
 * nothing: this stands in for it, and the request is refused only where it
 * reads from it or sends to it.
 */
export function closedTo(def: AnyMachineDef): object {
  const standIn = new Proxy(
    {},
    {
      get(_target, prop) {
        // Symbols are how the template tells kinds of value apart.
        if (typeof prop === 'symbol') return undefined
        throw new NotReachable(def)
      },
      has: () => false,
    },
  )
  markClosed(standIn, () => new NotReachable(def))
  return standIn
}
