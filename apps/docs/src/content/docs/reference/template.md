---
title: "template"
description: "The server rendering primitives: html, read, once, each/when/match, defer, raw, and directives."
sidebar:
  order: 4
---

`@statorjs/stator/template` is what `.stator` templates compile down to. You import from it directly when you write render functions in plain TypeScript.

## html

```ts
function html(strings: TemplateStringsArray, ...values: unknown[]): HtmlFragment
```

The tagged template that builds a page. Plain interpolated values are auto-escaped for their position (text or attribute value). Nested `html` fragments, `each`/`when`/`match` results and `read` results are handled structurally. Position rules are enforced: fragments and control-flow results go only in text position, and directive invocations only in attribute-name position. A violation throws at render time instead of emitting broken markup.

## read

```ts
function read<TDef, T>(instance: InstanceOf<TDef>, selector: (instance) => T): ReadResult<T>
function read<V, T>(entry: Entry<V>, selector: (value: V) => T): ReadResult<T>
function read<V, T>(collection: Collection<V>, selector: (view: CollectionView<V>) => T): ReadResult<T>
function read<V, T>(source: ReadResult<V>, selector: (value: V) => T): ReadResult<T>
function read<S extends readonly unknown[], T>(sources: S, selector: (...values) => T): ReadResult<T>
```

The reactive primitive. Called with a machine instance from the route context and a selector, it renders the current value and registers a binding at that DOM position. When a dispatch changes the selected value, the server emits a patch for exactly that slot. A `ReadResult` also feeds `each`, `when`, `match` and the `classList`/`styleList` specs to make those positions reactive.

The source may also be part of a [keyed collection](/guides/collections/), another read, or a list of sources:

- **An entry** (`collection.entry(key)`, or a row of `each(collection, …)`) gives the selector the record under that key and re-runs when that key changes.
- **A collection** gives the selector `{ ready, stale, members }` and re-runs on any change to it.
- **An array of sources** mixes machines, entries and collections. The selector gets one argument per source, each as a read of that source alone would give it, and re-runs when any of them changes.
- **A read** gives the selector that read's value, and the result is live on whatever the read is live on. It is how a component computes from a read it was handed as a prop.

Anything else as a source is a type error.

A read in text position whose selector returns `raw(…)` or a fragment gives markup: its place in the page is a region that is replaced when the value changes.

In a `.stator` template, `read:<name>={expr}` on an element or a component is the shorthand for a read of one source. See [the read: shorthand](/guides/templates/#the-read-shorthand).

## once

```ts
function once<V, T>(source: InstanceOf<TDef> | Entry<V> | Collection<V> | ReadResult<V>, selector: (value) => T): T
function once<T>(value: T): T
```

A machine's value as it is when that part of the page renders, with nothing bound. It marks a value that is rendered once on purpose, such as the starting value of a form field. `once(source, selector)` takes what `read` takes for one source and returns the plain value. `once(value)` returns the value and marks it for [`stator check`](/guides/templates/#a-value-rendered-once), which refuses a machine's value in markup that is in neither a `read` nor a `once`. In a template, `once:<name>={expr}` is the shorthand.

## each

```ts
function each<T>(
  items: ReadResult<readonly T[]>,
  fn: (row: Entry<T>) => HtmlFragment,
  opts: { key: (item: T) => string | number },
): EachResult
function each<V>(collection: Collection<V>, fn: (entry: Entry<V>) => HtmlFragment): EachResult
function each<V>(members: ReadResult<readonly Member<V>[]>, fn: (entry: Entry<V>) => HtmlFragment): EachResult
```

Renders a live list delimited by HTML comment markers. No wrapper element is injected, so the rows are real children of their parent: `each` works inside `<tbody>`, `<select>` and `<ul>`, and sibling selectors like `.a + .b` or `:nth-child` match what you wrote.

The list is a read of an array a machine holds, with a `key`. Each row is an `Entry<T>`: a handle with a string `key` and nothing else. Its fields are read with `read(row, …)` wherever the entry is passed. A change to the list emits per-row `insert`/`remove`/`move` patches, so focus and CSS transitions survive a reorder, and a change to one row runs that row's reads alone.

Two rules are enforced with thrown errors:

- Keys are unique strings or finite numbers.
- Each row renders **exactly one root element**, since the patch ops address rows by position. A row whose root is a `when()`, `match()` or `each()` has no element of its own when that region renders nothing, so it throws at render. Put the region inside the row's element: `<li>{when(…)}</li>`.

Given a [keyed collection](/guides/collections/), or a read of one whose selector returns members, `each` is keyed by the record's key and takes no `key`.

`each` does not take a plain array. An array that is not a machine's is rendered once with `array.map(…)`. See [Live lists](/guides/keyed-lists/).

## when

```ts
function when<T>(cond: T | ReadResult<T>, fn: () => HtmlFragment): BranchResult
```

Renders `fn()` when `cond` is truthy and nothing otherwise. The inactive branch's DOM is absent, not hidden. It re-renders only when truthiness flips, so a change between two truthy values doesn't swap.

## match

```ts
function match<TKey extends string>(
  key: TKey | ReadResult<TKey>,
  cases: Partial<Record<TKey, () => HtmlFragment>>,
): BranchResult
```

Renders the case matching `key`, or nothing when no case matches. Re-renders only when the key changes. When `key` is a `ReadResult` over a string-literal union, the cases are checked against that union.

## defer

```ts
function defer<T>(
  thunk: () => T | Promise<T>,
  arms: { ready: (value: Awaited<T>) => HtmlFragment; error?: (reason: unknown) => HtmlFragment },
): DeferResult
```

An async region inside a synchronous render. The thunk starts during the render pass (closing over frontmatter locals) and is awaited in parallel with every other `defer` on the page. The `ready`/`error` arm then renders inline. A synchronous or already-resolved value fills with no added latency. Without an `error` arm, a rejection bubbles to route-level error handling.

Unlike `each`/`when`/`match` results, a `DeferResult` registers no binding. The region is static and never re-diffed, and `/__events` recomputes never re-run the thunk, since that would run I/O under the session lock. Use it for request-scoped data. State that changes after first render belongs in a machine: see [Defer vs. machine](/recipes/defer-vs-machine/). The arm and result types are `DeferArms` and `DeferResult`.

A `defer` cannot sit in a part of the page that is rendered again: an arm of a `when()` or `match()` that a read drives, or a row of `each()`. It is filled once, as the page is first sent, so it is a compile error where the compiler can see it and throws at render where it is reached through a component.

## raw

```ts
function raw(html: string): HtmlFragment
```

The one documented unsafe seam. It wraps a trusted HTML string so it is emitted **verbatim**, bypassing auto-escaping. It is the server analog of React's `dangerouslySetInnerHTML`. Pass only markup you constructed or fully trust, never unsanitized user input. Typical use is an already-escaped serialized block. For JSON-LD, use [`JsonLd`](/reference/components/#jsonld) instead.

## on

```ts
function on(modifier: string, handler: () => EventDescriptor): DirectiveInvocation
```

The event directive, placed in attribute-name position: `${on('click', () => cart.send({ type: 'ADD' }))}`. The handler must be exactly one `machine.send(...)` call. It is serialized into a `data-event-*` attribute the client runtime posts back, and is not executed in the browser.

For `submit`, the handler can also be the descriptor `machine.submit(type, fixed?)` returns, passed directly: `on:submit={desk.submit('REGISTER')}`. The page runtime reads the form's controls into the event when the form is submitted, and the fields in `fixed` win over a control of the same name. The event must be declared with a schema in `events()` and cannot be `serverOnly`. A refused form is shown in its `error:for="field"` and `error:form` elements. See [forms and inputs](/guides/forms-and-inputs/).

## classList / styleList

```ts
function classList(spec: ClassListSpec): DirectiveInvocation
function styleList(spec: StyleListSpec): DirectiveInvocation
```

Compound-attribute directives that own the whole `class` / `style` attribute. A spec mixes static strings, arrays and `{ name: condition }` objects, where any condition (or entry) may be a `read()`. The directive registers one binding per machine in the spec, and any change re-emits the full composed attribute value in a single patch. The spec types are `ClassListSpec` and `StyleListSpec`.

## Frontmatter: the Stator macros

A `.stator` file's frontmatter has `Stator` in scope with nothing imported. The compiler rewrites each use, and the editor and `stator check` type them from `StatorMacros` in `@statorjs/stator/editor`.

```ts
interface StatorMacros {
  props<P>(): P
  machines(machines: MachineDef[] | ((request: RouteRequest) => Array<MachineDef | MachineAt>)): Handles
  forwarded(name: `on:${string}`): (() => unknown) | undefined
  request: RouteRequest
  response: RouteResponseContext
}
```

### Stator.machines

```astro
---
const [cart, products] = Stator.machines([CartMachine, ProductsMachine])
const [staff, customers] = Stator.machines((request) => [
  StaffMachine,
  OrgCustomers.at(request.params.org),
])
---
```

A route's machines, one binding per machine, in order. A list names machines that are the same for every request. A machine with a key is named by one of its instances, `Machine.at(key)`. Which instance is the request's to say, so the machines are then a function of the request. That function runs before the rest of the frontmatter, and it uses the request and nothing else the frontmatter declares. The page renders once every instance it names is ready. The compiler holds the function to an arrow that returns its array directly, with each key made of the request and what is on it, a constant and `??`. Naming a machine that has a key without one is a type error.

A key that does not fit the machine's schema, and a key its `load` says names nothing, are a page that is not found. A binding for a shared machine whose `access` rule reads the claims cannot be read until the page has asked `Stator.request.canReach(machine)`.

### Stator.request

The route's request, typed as [`RouteRequest`](/reference/server/#defineroute):

```ts
interface RouteRequest {
  raw: Request
  params: Record<string, string>
  query: Record<string, string | undefined>   // a plain object, not URLSearchParams
  readonly method: string
  readonly url: string
  readonly headers: Headers
  claims<T = unknown>(): T | undefined
  canReach<T>(machine: T): boolean             // narrows the machine so it can be read
  readonly error?: unknown                     // in routes/500.stator: what the page threw
  formData(): Promise<FormData>
  json<T = unknown>(): Promise<T>
  text(): Promise<string>
  arrayBuffer(): Promise<ArrayBuffer>
}
```

**`canReach(machine)`** says whether this visitor may reach a shared machine the route names, by the machine's `access` rule. A page that reads a machine its visitor may not reach answers `403`, so a page for guests and members alike asks first and reads the machine only where the answer is yes:

```astro
---
const [board] = Stator.machines([BoardMachine])
if (!Stator.request.canReach(board)) return Stator.response.redirect('/login', 303)
---
```

Until the page has asked, a `read`, a `send` or a property of such a machine is a type error in the editor and in `stator check`. `canReach` asks the rule and decides nothing itself: **who may reach a shared machine is its `access` rule, and who may send it an event is its guards.** Hiding a button in a template protects nothing. See [Asking before reading](/guides/shared-machines/#asking-before-reading).

### Stator.response

```ts
interface RouteResponseContext {
  status: number                    // default 200
  readonly headers: Headers
  readonly cookies: {
    set(name: string, value: string, options?: RouteCookieOptions): void
    delete(name: string, options?: { path?: string; domain?: string }): void
  }
  notFound(): never
  redirect(to: LocalPath, status: 301 | 302 | 303 | 307 | 308): never
  redirect(to: string, status: 301 | 302 | 303 | 307 | 308, options: { external: true }): never
  pass(): never
}
```

- **`notFound()`** sets the status to 404 and stops the route. The visitor is shown `routes/404.stator` when the app has one. A route's 404 is final: no other route is tried.
- **`redirect(to, status)`** sends the visitor somewhere else and stops the route. The status is said each time. The target is typed as a path on this site: a string written in place that starts with `/`, or what [`safeLocalPath`](/reference/server/#middleware--security) returns. A value from the request is a type error until it has been through `safeLocalPath`, and an external URL needs `{ external: true }` as a third argument. A target that would leave the site without it throws.
- **`pass()`** says the request is not this route's to answer and stops the route. The next route that matches the path is tried.
- Each of the three stops the route where it is called, and each reads well after `return`: `if (!post) return Stator.response.notFound()`. A `return` with no value ends a page under whatever status it set.
- Setting `status` and going on to render draws the route's own markup under that status.

A file named for a status, `routes/403.stator` or `routes/503.stator`, is the app's page for it, and `routes/500.stator` is shown when a page throws. See [routing](/guides/routing/#not-found-and-routes404stator).

### Stator.props and Stator.forwarded

`Stator.props<P>()` is a component's props, typed by `P`. `Stator.forwarded('on:click')` is a directive a parent wrote on the component, for the component to place on an element of its own. Only `on:` directives forward. See [forwarding events to a component](/guides/templates/#forwarding-events-to-a-component).

## Lower-level exports

What the compiler's output and the recompute pass run on. These are the Toolchain tier of the [stability policy](/reference/overview/#stability-policy) and may change in a minor. `HtmlFragment`, `ReadResult` and `InstanceOf` are the exceptions: your own render functions type against them, and they are Stable.

- `HtmlFragment` / `createHtmlFragment` / `isHtmlFragment`: the branded fragment type and its constructors.
- `ReadResult` / `isReadResult`: the reactive-value carrier `read()` returns.
- `EachResult` / `isEachResult`: the list result shape.
- `BranchResult` / `isBranchResult` / `renderBranchBody`: the `when`/`match` equivalents.
- `DeferResult` / `isDeferResult`: the `defer` result shape. There is no body renderer, since defer regions never re-render.
- `isDirectiveInvocation`: directive invocation plumbing.
- `spreadAttrs`: the attribute-bag renderer `{...rest}` lowers to.
- `clientShellAttrs`: attributes the compiler puts on a client island's server-rendered shell.
- `InstanceOf`: the re-exported machine instance type (what `read`'s first parameter is). An instance's `state` is typed to the machine's state-name union and its `send()` to the event union, so a typo in a state comparison, an event name or a payload is a compile error. `HandleOf` is what a page holds for a machine it names: the instance, once the page may read it.
- `ownContent` / `trustedMarkup`: what the `read:text` and `read:html` directives lower to, and the wrapper `read:html` puts around its value.
- Attribute types: `HTMLAttributes<Tag>` (a component's typed pass-through surface, see [attribute spread](/guides/templates/#attribute-spread)), `GlobalHTMLAttributes`, `AriaAttributes`, `ElementSpecificAttributes`, `StatorIntrinsicElements`, `StatorDirectiveAttributes`, and `Reactive` (the wrapper admitting a `ReadResult` where a plain value is expected). `SpreadAttrs` types the `{...rest}` bag.
