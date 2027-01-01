import type {
  AnyMachineDef,
  BrowserEventOf,
  Reached,
  InstanceOf as SelectorsOf,
  StateNameOf,
} from '../engine/index.ts'
import type { EventDescriptor } from '../server/render-context.ts'
import { HTML_FRAGMENT, hasBrand } from './brand.ts'

/**
 * The template-facing shape of a machine instance: the engine's selector view
 * (each selector as a property carrying its return type, callable if it returns
 * a function) plus the framework-provided `send` / `state` / `snapshot`. Both
 * `state` (the state-name union) and `send` (the event union) are typed to the
 * machine's own def, so `s.state === 'ready'` and `m.send({ type: 'SAVE', … })`
 * autocomplete and a typo — in the name or the payload — is a compile error.
 */
export type InstanceOf<TDef extends AnyMachineDef> = SelectorsOf<TDef> &
  InstanceCommon<StateNameOf<TDef>, BrowserEventOf<TDef>>

/** What a page holds for a machine it names: the instance, once the page may
 *  read it. See `Reached`. */
export type HandleOf<TDef extends AnyMachineDef> = Reached<TDef, InstanceOf<TDef>>

export interface InstanceCommon<
  TStateKey extends string = string,
  TEvent = { type: string; [k: string]: unknown },
> {
  send(event: TEvent): EventDescriptor | undefined
  /**
   * Describe a form for `on:submit`: the form's controls become the fields of
   * the named event when the visitor submits it. `fixed` holds the fields the
   * page already knows, and a control cannot override one.
   *
   * When the event commits, the page shows the state the machine moved to
   * and the form is reset: each control goes back to the value it was
   * rendered with, as the browser's own reset does. A refused event leaves
   * the form as it was typed, to be corrected. `{ reset: false }` leaves it
   * as typed after a commit as well.
   */
  submit<
    K extends TypeOf<TEvent>,
    // biome-ignore lint/complexity/noBannedTypes: "no fixed fields" is the empty object type
    F extends Partial<PayloadOf<TEvent, K>> = {},
  >(
    type: K,
    fixed?: F & { [X in Exclude<keyof F, keyof PayloadOf<TEvent, K>>]: never },
    options?: SubmitOptions,
  ): FormDescriptor<Omit<PayloadOf<TEvent, K>, keyof F>>
  readonly state: TStateKey
  readonly snapshot: unknown
}

/** How a form behaves once its event has been answered. */
export interface SubmitOptions {
  /** Whether the form is reset when its event commits. Default: true. */
  reset?: boolean
}

type TypeOf<TEvent> = TEvent extends { type: infer K extends string } ? K : never

/** One event's fields as a sender writes them, without its `type`. */
type PayloadOf<TEvent, K> = Omit<Extract<TEvent, { type: K }>, 'type'>

/** What `machine.submit(...)` returns. `Fields` is what the form's controls
 *  still have to supply: the event's fields less the ones the page fixed. It
 *  exists only as a type, for the check of a form against its event. */
export type FormDescriptor<Fields> = EventDescriptor & { readonly __form?: Fields }

/**
 * Opaque marker for rendered HTML chunks. Produced by the `html` tag and
 * `raw()`. The brand is symbol-keyed (./brand.ts), so a look-alike object
 * parsed from JSON is not a fragment and renders as escaped text.
 */
export interface HtmlFragment {
  readonly [HTML_FRAGMENT]: true
  readonly html: string
}

export function createHtmlFragment(html: string): HtmlFragment {
  return { [HTML_FRAGMENT]: true, html }
}

export function isHtmlFragment(v: unknown): v is HtmlFragment {
  return hasBrand(v, HTML_FRAGMENT)
}
