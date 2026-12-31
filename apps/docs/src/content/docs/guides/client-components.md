---
title: Client components
description: "Whole-file custom elements: StatorElement, use(), machine(), attrs, refs, and seeds."
sidebar:
  order: 4
---

A client component is a whole `.stator` file that compiles to a custom element running in the browser. Use one when state should stay [client-side](/concepts/server-client-boundary/): instant, local, with no round trip. A client component is also called an island.

## Define an island

The root is a custom element, and the `<script>` exports a `StatorElement` subclass whose name matches the tag:

```astro title="templates/theme-toggle.stator"
<theme-toggle>
  <button on:click={toggle}>{read(theme, (t) => t.label)}</button>
</theme-toggle>

<script>
  const Theme = machine(
    { mode: 'light' },
    {
      on: { TOGGLE: (s) => { s.mode = s.mode === 'light' ? 'dark' : 'light' } },
      select: { label: (s) => s.mode === 'dark' ? '☾' : '☀' },
    },
  )

  export class ThemeToggle extends StatorElement {
    theme = use(Theme)
    toggle() { this.theme.send('TOGGLE') }
  }
</script>
```

The tag `<theme-toggle>` and the class `ThemeToggle` must match. Name the file for the tag as well, with one island per file: `templates/theme-toggle.stator` defines `<theme-toggle>`.

## The server fence

An island file may open with a `---` fence, as a server component does, and the fence behaves the same way. It runs **on the server, once per render of the shell**, and its bindings are in scope for the template. The shell is the island's markup as the server renders it. The `<script>` and the fence never see each other: fence bindings are not client globals, and script members are not in the fence's scope.

```astro title="templates/reg-form.stator" side="none"
---
// server: runs per shell render, never ships to the browser
import { TICKETS } from '../lib/rules.ts'
---
<reg-form>
  <select name="ticket">
    {TICKETS.map((t) => <option value={t}>{t}</option>)}
  </select>
  <button on:click={submit}>register</button>
</reg-form>

<script>
  // browser: hydrates onto the server-rendered shell
  export class RegForm extends StatorElement {
    submit() { /* … */ }
  }
</script>
```

As a rule of thumb, **the fence is for server work the island owns, and data that differs per use stays a prop.** A catalog the form always renders, a computed constant or a database query goes in the fence. A pre-fill value for one visitor, or a parent's `read()`, is a prop, because it varies by use site.

The fence runs once per render of the shell. An island placed three times runs its fence three times, and a server re-render that contains the island runs it again, as a server component's frontmatter does.

### Typing the shell's props

An island's attributes are declared by `static attrs`. Everything else its use site passes is a prop of the shell: it renders on the server and never reaches the browser. Left undeclared, those props are open, so any prop is accepted and none is checked. Declare them in the fence with `Stator.props`, as a server component does:

```astro title="templates/variant-picker.stator" side="none"
---
import type { Colorway } from '../lib/catalog.ts'

const { colorways } = Stator.props<{ colorways: Colorway[] }>()
---
<variant-picker>
  {colorways.map((c) => <label title={c.label}>{c.value}</label>)}
</variant-picker>

<script>
  export class VariantPicker extends StatorElement {
    static attrs = { unitPrice: Number }
  }
</script>
```

The island's props are then that type plus its attrs, and closed: `<VariantPicker colorwys={…} />` is a type error, and so is a missing `colorways`. The two declarations stay separate on purpose. `static attrs` is what crosses to the browser, and the fence type is what only the shell needs. To destructure an attr in the fence, name it in the type as well.

A type the fence declares or imports with `import type` can be used in the `<script>`: types are erased, so nothing follows them into the bundle. A fence value cannot, and the compiler says so and names it.

Three mistakes are compile errors:

- **Route-only markers stay route-only.** `Stator.machines`, `Stator.request`, and `Stator.response` are rejected in an island's fence, as in any component.
- **No fence values in the `<script>`.** The fence runs on the server and the script in the browser. Import the module in the script too, or hand the value over as an attribute.
- **No name collisions with `use()` fields.** A fence `const theme = …` beside a `theme = use(Theme)` field is ambiguous, because the template could not tell the server value from the client machine. The compiler makes you rename one.

## machine() and use()

`machine(context, behavior?)` defines a small client machine inline: plain data first, then `on` (events) and `select` (derived values). The split is what makes the types work. Handlers and selectors see the context fully typed (`s.mode` above is a `string`). `use(Def, seed?)` returns an instance whose context keys and selector results are typed properties, so `this.theme.mode` and `this.theme.label` type-check like anything else.

Events are typed in three tiers:

- **No `on` map.** A machine that only holds data accepts nothing. Its context is set at construction and read for display, and `send` is a compile error.
- **An `on` map.** The event names derive from its keys, so `send('TOGLE')` is a compile error. Payloads stay open.
- **A declared union.** `events: {} as E` gives full payload typing, with each handler narrowed to its own event. A client machine's events never arrive from outside, so they are a type and need no schemas:

```ts
const Checks = machine(
  { emailError: null as string | null },
  {
    events: {} as { type: 'CHECK'; value: string } | { type: 'RESET' },
    on: {
      CHECK: (s, e) => { s.emailError = emailError(e.value) }, // e.value: string
      RESET: (s) => { s.emailError = null },
    },
  },
)
```

### Machines with real states

`machine()` has one implicit state. When an island needs a chart with named states and `to` transitions, define it with `defineMachine` in its own module and pass the import to `use()`:

```ts
// lib/wizard.ts
import { defineMachine, events } from '@statorjs/stator/machine'

export default defineMachine({
  name: 'Wizard',
  lifecycle: 'session',
  events: events({ NEXT: null, BACK: null }),
  context: { answers: [] as string[] },
  initial: 'intro',
  states: {
    intro: { on: { NEXT: { to: 'details' } } },
    details: { on: { BACK: { to: 'intro' } } },
  },
  selectors: { answered: (ctx) => ctx.answers.length },
})
```

```astro title="templates/setup-wizard.stator"
<script>
  import Wizard from '../lib/wizard.ts'

  export class SetupWizard extends StatorElement {
    wizard = use(Wizard)
    next() { this.wizard.send({ type: 'NEXT' }) }
  }
</script>
```

Passing the import to `use()` is what puts the machine's code in the island's bundle. See [running a machine, or addressing one](/concepts/server-client-boundary/#running-a-machine-or-addressing-one). It is an ordinary machine module, written like any other, and the same file tests in Node with `createActor`. Its `events()` map is emptied in the bundle: the browser needs the event types, which are erased, and never the schemas, so a validator the map uses is not shipped. Keep it [portable](/concepts/state-machines/#capabilities): a machine that reads another machine fails the build when an island runs it.

The handle carries the current state's name as `state`, typed to the machine's state names: `read(wizard, (w) => w.state === 'details')`. A `machine()` handle has it too (always `'active'`), unless the context or a selector is itself named `state`.

A reusable machine is a function that returns one. Each call gives a machine its own name, which is what lets the server register several:

```ts
// lib/toggle.ts
export const makeToggle = (name: string) =>
  defineMachine({
    name,
    lifecycle: 'session',
    events: events({ TOGGLE: null }),
    context: { on: false },
    initial: 'idle',
    states: { idle: { on: { TOGGLE: (ctx) => { ctx.on = !ctx.on } } } },
    selectors: {},
  })
```

```astro title="templates/nav-menu.stator"
<script>
  import { makeToggle } from '../lib/toggle.ts'
  const Menu = makeToggle('Menu')

  export class NavMenu extends StatorElement {
    menu = use(Menu)
  }
</script>
```

### Eager vs deferred seeds

The optional seed sets the initial context. Pass a plain object for static values. Pass a thunk when the seed reads `this.attrs` or the browser. Neither is available when the field is constructed, and a thunk waits until the element connects:

```js
qty = use(Qty, () => ({ unitPrice: this.attrs.unitPrice }))
```

## this.attrs

Declare an island's attributes with a static map of coercers. A camelCase name in the map is the kebab-case DOM attribute, and `Boolean` is a presence flag:

```js
static attrs = { unitPrice: Number, selected: Boolean }
// reads <… unit-price="12" selected>
```

`this.attrs` is typed from that map, with nothing else to write: `this.attrs.unitPrice` is `number | undefined` (an absent attribute reads as `undefined`), `this.attrs.selected` is `boolean`, a custom coercer gives its return type, and an attribute you did not declare is a type error.

## this.refs

Elements marked [`ref:name`](/guides/directives/#ref-element-handles) are reachable as `this.refs.name`.

## Lifecycle

Machine [actors](/concepts/state-machines/#definition-actor-instance) start on `connectedCallback` and stop on disconnect. A client machine's `read()`s and `effect()` subscribe to state and write the DOM directly. Nothing is re-rendered on the client.

### Before the island connects

The shell is server HTML, and a client machine does not exist on the server, so a client `read()` renders nothing there: empty text, and no attribute. On a cached page that is the first paint, and with scripting off it is the only one. Give the read a third argument and the shell renders that until the island connects:

```astro title="templates/cart-button.stator" side="none"
<cart-button>
  <button on:click={open}>Cart ({read(cart, (c) => c.count, props.count)})</button>
  <p hidden={read(cart, (c) => c.count > 0, props.count > 0)}>Your cart is empty.</p>
</cart-button>
```

The fallback is an ordinary shell expression, evaluated once on the server: a literal, a prop, a fence value. It cannot read a client machine. On connect the read replaces it with the machine's value, so make the two agree, usually by seeding the machine from the same prop the fallback uses.

## Islands are leaves

Islands are the only code Stator bundles, and by design there is no bundler plugin to configure. Tailwind, global CSS, images, and WASM are handled outside the bundler, so they apply to the whole app and not only to islands. See [Styling and assets](/guides/styling-and-assets/).

An island's markup is its own template. Server-rendered content does not pass through it, and that boundary is deliberate. Four channels cover composition with the server:

1. **Live attrs in.** Pass a `read()` as an island prop and the attribute becomes a live server binding. Declared attrs are observed: implement `${key}Changed(next)` and every patch arrives there, coerced as your `static attrs` declares.

   ```astro
   <StockBadge stock={read(inventory, (i) => String(i.stock[sku]))} />
   ```

   ```js
   static attrs = { stock: Number }
   stockChanged(next) { this.render(next) }
   ```

2. **`dispatch` out.** This is the one place an island visibly crosses to the server. See "Committing to the server" below.

3. **Observing server-owned DOM.** For regions the server keeps current outside the island, use the platform's own tools (`querySelector`, `MutationObserver`). An island is a custom element. Prefer channel 1 when the data can arrive as an attr.

4. **Server-rendered sections (the adopt pattern).** An island's template may contain expressions the server evaluates: maps over props with nested JSX, or a whole rendered component passed as a prop. The shell renders them per use, and the class adopts them by querying:

   ```astro
   <div class="opts" ref:opts>
     {props.options.map((o) => <button class="opt" data-id={o.id}>{o.label}</button>)}
   </div>
   ```

   ```js
   connectedCallback() {
     super.connectedCallback()
     for (const b of this.querySelectorAll('.opt')) {
       b.addEventListener('click', () => this.pick(b.dataset.id))
     }
   }
   ```

   `on:` directives and a client machine's `read()`s do not reach inside these server sections. The class does the wiring, which is the point of the pattern.

## Checking a form with the machine's schema

An island that wants to check input before sending it imports the schema by name and runs it:

```ts
import * as v from 'valibot'
import { Email } from '../lib/schemas.ts'

const result = v.safeParse(Email, input.value)
if (!result.success) this.checks.send({ type: 'EMAIL_ERROR', message: result.issues[0].message })
```

The schema can live in a shared module, or be a named export of the machine module (`export const Register = v.object({ … })`, used in the map as `REGISTER: Register`). Either way the import is what puts the schema and the validator in this island's bundle. `Machine.events` is not a way to reach one: reading it in an island script is a build error that says to import the schema by name.

A schema kept in a module that also holds functions a machine calls stays in any bundle that includes that module. Keep schemas in the `events()` map, beside it, or in a module of their own.

## Committing to the server

To change server state from an island, dispatch to a server machine:

```js
const result = await dispatch(CartMachine, { type: 'ADD_ITEM', productId: id })
```

`dispatch` resolves `{ ok, committed, patchCount }`, which are three different facts:

- `ok` says the request reached the server and was answered.
- **`committed`** says the event transitioned a machine. An event a guard dropped is `ok && !committed`.
- `patchCount` is how many patches were applied to this page.

A button that announces success should look at `committed`. An answer that did not commit carries the guard's `refusal` when it gave one.

A [shared machine](/guides/shared-machines/) takes the same call when its `access` rule lets this visitor in. One instance of a machine with a key is named with `Machine.at(key)`:

```js
await dispatch(OrgCustomers.at(this.attrs.org), { type: 'ACTIVE', id })
```

The page has to have named that instance in its `Stator.machines`, and an event for any other is refused.

An island is code the visitor runs, so nothing it does is a check. Anyone can send any event the machine declares with any payload, and the key and the payload are only what the sender says. The machine's `access` rule decides who reaches it, its guards decide what each sender may do, and an event only server code raises is marked [`serverOnly`](/guides/shared-machines/#what-a-browser-may-send). A guard reads who is sending from `sender()` or the session's claims, never from a field of the event.
