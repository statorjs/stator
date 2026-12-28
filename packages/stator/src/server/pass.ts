/**
 * How a GET route says the request is not its to answer. `pass()` throws this,
 * so nothing after it in the route runs, and the dispatch that called the
 * route catches it and tries the next route that matches the path.
 *
 * It is not a 404. A route that knows the thing asked for does not exist
 * answers 404. A route that only knows the request is not one of its own,
 * such as a catch-all that serves some paths under a prefix and not others,
 * passes.
 */
export class PassSignal extends Error {
  override readonly name = 'PassSignal'
  constructor() {
    super(
      'stator: pass() was called outside a GET route. It hands a GET request to the next route ' +
        'that matches, and has no meaning anywhere else.',
    )
  }
}

export function pass(): never {
  throw new PassSignal()
}

export function isPass(err: unknown): err is PassSignal {
  return err instanceof PassSignal
}

/**
 * How a page says it is done with no markup of its own: `notFound()` throws
 * this once it has set the status. The render that catches it has an empty
 * body, which is what a `return` with no value from a page's frontmatter
 * gives too.
 */
export class StopSignal extends Error {
  override readonly name = 'StopSignal'
  constructor() {
    super('stator: notFound() was called outside a page render.')
  }
}

export function isStop(err: unknown): err is StopSignal {
  return err instanceof StopSignal
}
