import type { Collection, CollectionView, Entry } from '../collection/collection.ts'
import { isCollection, isEntry } from '../collection/collection.ts'
import { defForProxy } from '../server/instance-proxy.ts'
import { isReadResult, type ReadResult, read } from './read.ts'

/**
 * A machine's value as it is when the page renders, with nothing bound to it:
 * `<input value={once(todo, (t) => t.title)} />`. It is how a template says a
 * value is rendered once on purpose, such as the starting value of a field
 * someone will type in, which a live value would overwrite.
 *
 * `once(source, selector)` takes what `read` takes for one source: a machine,
 * an entry, a collection or a read. `once(value)` marks a value the
 * frontmatter already took from a machine. Either gives the plain value, so
 * it goes anywhere a value does. `stator check` refuses a machine's value in
 * markup that is in neither a `read` nor a `once`.
 */
export function once<T, TResult>(source: ReadResult<T>, selector: (value: T) => TResult): TResult
export function once<T, TResult>(entry: Entry<T>, selector: (value: T) => TResult): TResult
export function once<V, TResult>(
  collection: Collection<V>,
  selector: (view: CollectionView<V>) => TResult,
): TResult
export function once<T, TResult>(value: T, selector: (value: T) => TResult): TResult
export function once<T>(value: T): T
export function once(value: unknown, selector?: (value: never) => unknown): unknown {
  if (!selector) return value
  const live =
    isReadResult(value) ||
    isEntry(value) ||
    isCollection(value) ||
    (typeof value === 'object' && value !== null && defForProxy(value) !== undefined)
  // A read resolves the source as it is now, in a later render of an arm or a
  // row as much as in the first. Its value is taken and the read is dropped.
  if (live) return read(value as never, selector as never).value
  return (selector as (value: unknown) => unknown)(value)
}
