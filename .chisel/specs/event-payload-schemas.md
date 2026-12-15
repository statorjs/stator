---
title: Event payload schemas
status: draft
created: 2026-11-22
updated: 2026-12-13
area: engine
---

## What and Why

A machine's events are a type and nothing else: `events: {} as DeskEvents` is a phantom the engine never reads (`engine/define-machine.ts:34-36`). `/__events` checks the envelope (`machine` is a string, `event.type` is a string; `eventSchema`, `server/http.ts:133`) and passes the rest through, so a field typed `number` reaches a guard as whatever JSON the browser sent. The docs say so in a section titled "What arrives is JSON, not your event type" (`guides/dispatching-events.md`), and the registration starter's rules all take `unknown` for that reason (`examples/registration/lib/rules.ts`: "on the server, its input is JSON from a browser").

The 3.0 audit closed the demonstrated holes with the per-route event gate and the 64 KiB cap, and deferred this (ROADMAP, Primitives). It is also the stated prerequisite of agent tools (ROADMAP, Developer tooling).

Decided by Tony (the records are at the bottom of this file; the validator decision was reconfirmed on 2026-12-10):

- An event defines a schema, its TypeScript type is inferred from it, and the schema validates where the event enters from outside.
- The schema is any Standard Schema validator the app brings. Stator ships none and re-exports none. Valibot is the one the docs and scaffolds use.
- From 4.0 every event on a `defineMachine` machine has a schema or `null`. 3.2 introduces the map and reports what is missing; 4.0 requires it.
- Editing a schema resets that machine's sessions on deploy. A validator release short of a major does not (2026-12-12).

This spec depends on [[refused-dispatch-reasons]] (3.1). A payload that fails its schema is a refusal: a 422 with `committed: false` and `refusal: { code: 'invalid', issues }`. There is no second error channel.

## Success Criteria

- A machine declares its events as a map of schemas; guards, actions, effects, `send` and `dispatch` are typed from it with no separate union.
- `/__events` validates an event after every existing admission check and before the session lock. A failure answers **422** with `{ patches: [], directives: [], committed: false, refusal: { code: 'invalid', issues } }`, one issue per bad field. The machine is never sent the event.
- Guards and actions receive the schema's **output**. A key the schema does not declare does not reach the machine.
- A Valibot, Zod or ArkType schema works in the same map. Stator's own `package.json` gains no validator.
- An app whose events carry no payload (`events({ INC: null })`) installs nothing beyond `@statorjs/stator`.
- A machine that keeps `events: {} as E` validates nothing and answers exactly as in 3.1. It is listed in the 3.2 report.
- Dev boot lists every event that no `events()` map declares. `stator build` and `stator check` say nothing about it unless `events.schemas` is `require`, where a type-only machine fails them; `check` stays static either way.
- An island that only dispatches to a machine ships no schema and no validator. An island that runs a machine with `use()` ships neither, unless its own code references a schema as a value. Bundle-content tests prove both, with Valibot.
- At 4.0 an event with no schema fails the build and the boot, and `{} as E` is gone.

## Constraints

- 3.2 is a minor. `defineMachine`'s type parameters and their inference do not change (the `NoInfer` note at `define-machine.ts:58-64` is why).
- The engine does not validate. `createActor` and `send` never call a schema; validation is the host's job at an ingress. This keeps the engine I/O-free and keeps validators out of the client actor's path.
- No validator dependency, built-in or re-exported. The Standard Schema interface is types, copied into the tree. `zod` leaves Stator's code in 3.2 and its `package.json` at 4.0.
- The *requirement* covers every event of every `defineMachine` machine. *Validation* runs once, at the door an event comes in through. The two are separate rules and the spec keeps them apart.
- Validation never reveals more than the gates already allow: at `/__events` it runs only for an event the route offers, on a session machine, that is not `serverOnly`.
- One refusal channel, the 3.1 envelope and its 422.

## Approach

### Declaring events

```ts
import { defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'

const DeskMachine = defineMachine({
  name: 'DeskMachine',
  lifecycle: 'session',
  events: events({
    REGISTER: v.object({
      name: v.pipe(v.string(), v.minLength(2), v.maxLength(60)),
      email: v.pipe(v.string(), v.email("That doesn't look like an email address.")),
      seats: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_SEATS_PER_PARTY)),
      ticket: v.picklist(TICKETS),
      updates: v.optional(v.boolean()),
    }),
    REMOVE: v.object({ id: v.string() }),
    CLOSE: null,                                   // no payload
    CHARGE_OK: v.object({ receipt: v.string() }),  // raised by an effect; typed from the schema, never run
  }),
  …
})
```

`valibot` is in the app's `package.json`, not Stator's. A machine whose events are all `null` imports no validator.

**A map, keyed by event type.** The key is the `type`; the schema describes the payload without it. A map is enumerable at runtime, which a union schema is not without vendor-specific introspection: a door looks a schema up by `event.type`, the report lists which events have one, and a tool list can read one schema per key. It also keeps the discriminant out of every schema.

Three kinds of value:

- a Standard Schema whose output is an object: validated wherever the event enters from outside, and the source of the event's type everywhere;
- `null`: the event has no payload. It counts as schema'd; extra keys are dropped;
- `serverOnly<T>()` or `serverOnly(schema)`: the browser may not send this event. It is the map's form of the `serverOnly` list, and it counts as declared.

```ts
import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'

events: events({
  CHECKOUT: v.object({ token: v.string() }),             // sent by a page
  CHARGE_OK: serverOnly<{ receipt: string }>(),          // an effect's completion: typed, no validator
  CHARGE_FAILED: serverOnly<{ reason: string }>(),
  PAYMENT_WEBHOOK: serverOnly(v.object({ id: v.string(), status: v.picklist(['paid', 'failed']) })),
  CLOSE: null,
}),
```

One word for one idea, in both places it appears: a `serverOnly` event is refused at `/__events` with the 403 the list already produces (`http.ts:832`), and nothing else about who may raise it changes. Server code is the only sender, which covers the engine (an effect or entry-effect completion, an `after` send, an emit delivered through `subscribes`) and the app's own handlers (API-route `dispatch`, `dispatchToApp`).

- `serverOnly<T>()` is typed and carries no schema. The payload is whatever server code passes, checked by TypeScript at the call and by nothing at runtime, which is what a `serverOnly` event with a type-only union is today. It needs no validator, so an app whose only payload events are engine-raised installs none.
- `serverOnly(schema)` takes a schema for a server-only event whose payload comes from outside the process: a webhook body, a form a handler parsed. API-route `dispatch` and `dispatchToApp` validate it like any other schema'd event; the wire still refuses it.

A map entry marked `serverOnly` implies the type is in the machine's `serverOnly` set, so the list does not repeat it. The list keeps working through 3.x (a machine still on `{} as E` has nowhere else to say it), and naming a type in both is allowed. See Open Questions for the list's future.

This is what separates the marker from the rejected `unchecked`: the hole `unchecked` left was at the wire, where the payload is a stranger's JSON. `serverOnly<T>()` closes the wire and leaves typed-only exactly where it already is, in the app's own server code.

**There is no `unchecked<T>()`**, a typed entry that is neither validated nor refused anywhere. The decision record left open whether 3.2 needs it as a bridge. It does not, and it is never introduced:

- The 3.x bridge already exists and is per machine: a machine keeps `events: {} as E` until it moves, and then moves whole. The report counts machines and events either way.
- What `unchecked` would save is writing a schema for an event that 4.0 requires a schema for. It would be API that is deprecated the day it ships and removed one major later.
- An engine-raised event declares its type with `serverOnly<T>()`, which the wire enforces; `unchecked` would be the same entry with the enforcement taken out.
- The case `unchecked` looks necessary for, a payload that is not JSON, the vendor already covers, and the choice is visible in the machine's code: `v.date()` for a `Date`, `v.instance(Receipt)` for a class instance, `v.custom<Order>(() => true)` or `v.any()` for "typed, not checked". An effect completion can carry any of them; a wire event cannot (JSON has no `Date`), and a schema that says otherwise refuses every request, which is a visible bug.

The cost: converting a machine with twenty events is one edit, not twenty. Accepted.

**`events()` is a helper, not a new shape for the `events:` key.** It returns a value typed as the event union, so `defineMachine` infers `E` from `events?: E` exactly as it does from `{} as DeskEvents`. At runtime the value carries the map under a symbol; `defineMachine` reads it into `def.events`. In 3.x `{} as E` remains valid: `def.events` is `undefined` and nothing is validated.

```ts
// engine/events.ts
type PayloadSchema = StandardSchemaV1<unknown, object>
type EventEntry = PayloadSchema | ServerOnly<object, unknown> | null

export function serverOnly<T extends object = {}>(): ServerOnly<T>
export function serverOnly<S extends PayloadSchema>(schema: S): ServerOnly<OutputOf<S>, InputOf<S>>

export function events<const M extends Record<string, EventEntry>>(map?: M): EventsOf<M>

type EventsOf<M> = {
  [K in keyof M & string]: Simplify<
    { type: K } & OutputOf<M[K]> & { readonly [CHECKED]?: Brand<K, InputOf<M[K]>, OutputOf<M[K]>> }
  >
}[keyof M & string]

// SameAsOutput when the two types are identical, else `{ type: K } & In`.
type Brand<K, In, Out> = Same<In, Out> extends true ? SameAsOutput : Simplify<{ type: K } & In>
```

`OutputOf` and `InputOf` read `~standard.types.output` and `.input`; for `null` both are `{}`. For `serverOnly<T>()` both are `T`, and for `serverOnly(schema)` they are the schema's. `defineMachine` adds every type marked `serverOnly` in the map to the def's `serverOnly` set. The output is constrained to `object`, not `Record<string, unknown>`, which an interface does not satisfy.

```ts
// engine/types.ts
export interface EventDef {
  /** The payload's schema, or null when there is none to run: the event has
   *  no payload, or it was declared with `serverOnly<T>()`. */
  schema: StandardSchemaV1 | null
  /** false for an event declared `null`, which a door reduces to `{ type }`. */
  payload: boolean
  /** 'server': the browser may not send it (marked in the map, or in the list). */
  trust: 'client' | 'server'
}

export interface MachineDef<…> {
  …
  /** Event type → what the machine declared for it. Undefined when the machine
   *  declares its events as a type only (`{} as E`, 3.x) or is a client `machine()`. */
  events?: Readonly<Record<string, EventDef>>
}
```

Each event is an object so that what is known about it can grow (a label, a description, a risk level, a schema version or `$id`) without the def changing shape again; 3.2 stores the three facts a door needs. The four ways to declare an event:

| Map entry | `schema` | `payload` | `trust` |
|---|---|---|---|
| a schema | the schema | `true` | `client` |
| `null` | `null` | `false` | `client` |
| `serverOnly<T>()` | `null` | `true` | `server` |
| `serverOnly(schema)` | the schema | `true` | `server` |

`payload` is there because `schema: null` alone cannot tell an event with no payload from a `serverOnly<T>()` event, and a door strips the first and passes the second through. A type named in the `serverOnly` list is `trust: 'server'` whatever its entry. A def spread back into `defineMachine` (`{ ...Base, name }`) brings its record under the `events` key, and `defineMachine` copies it.

**An effect's return annotation needs the union by name.** With a hand-written union the annotation is `Promise<DeskEvents | null>`. With a map the union is inferred, so the map is hoisted and named: `const DeskEvents = events({…})`, `type DeskEvent = typeof DeskEvents`, `events: DeskEvents`. A machine with no effect or entry effect can keep the map inline. `EventOf<typeof Desk>` cannot be used inside `Desk`'s own definition.

`describeMachine` (`engine/describe.ts`) gains `declared: string[] | null`: the map's keys, or `null` when there is no map.

**Client `machine()` machines are exempt, in 3.2 and at 4.0.** They are built on the engine's `defineMachine` with `events: {} as ClientEvent` (`client/machine.ts:121-129`), run only through `createActor` in an island, and no event reaches them from outside. They keep their three typing tiers (none, derived from `on` keys, declared `{} as E`). At 4.0 `machine()` reaches the engine through an internal entry that does not require a map.

### Input and output

The machine sees the parsed output. It has to: the output is the only value the schema vouches for. Passing the raw input on would hand the guard the undeclared keys and untransformed values that validation exists to remove.

So there are two types per event, and they differ whenever a schema transforms, coerces or defaults (`v.pipe(v.string(), v.isoTimestamp(), v.transform((s) => new Date(s)))` takes a string and gives a `Date`):

- handlers, effects' completions, emit payloads and `EventOf<D>` use the **output**. That is `E`, unchanged in meaning;
- everything that hands an event in from outside uses the **input**: `BrowserEventOf<D>` (island `dispatch`, template `send`; `engine/types.ts:339`, `template/types.ts:18`), API-route `dispatch` (`server/routing.ts:147`), `dispatchToApp` and its bound forms (`server/app-dispatch.ts:20`, `create-app.ts:183`, `boot.ts:28`, `dev.ts:93`, `dev-native.ts:76`). These read a new `EventInputOf<D>`.

The input type rides on each union member as an optional property under a unique symbol (`CHECKED` above). It does not appear in a handler's completions or in anything that reads string keys (optional, symbol-keyed), survives `Extract<E, { type: K }>` in `OnMap`, and needs no new type parameter on `MachineDef`. `EventInputOf<D>` maps each member to its input when the brand is present and leaves the member alone otherwise (a `{} as E` machine, a client machine). The brand is also what tells a union made by `events()` from a hand-written one at the type level, which the 4.0 cutover uses.

The brand is visible in one place, a hover: each member shows a `readonly [CHECKED]?:` line. Where a schema's input and output are the same type, which is most schemas, that line holds the name `SameAsOutput` and not a second copy of the payload. A member whose schema transforms or defaults shows its input there in full.

With no built-in validator, every schema is a vendor schema and transforms are ordinary, so the brand is not optional polish. It was spiked first and held (`tests/event-schemas.test-d.ts`; also checked against Zod 3.25 schemas with a transform, a coercion, a default and a discriminated union, which is the one real validator in the workspace until Valibot arrives in PR 4).

**Parse once, at the door.** An event from outside is parsed; an event the engine raises is already an output and is not parsed again (a string-to-`Date` transform would fail on its own output).

| Origin | Validated | Typed against | A failure goes to |
|---|---|---|---|
| `/__events` (template `send`, island `dispatch`) | yes | input | a 422 with the envelope's `refusal` |
| API-route `dispatch(Machine, event)` | yes | input | the returned `{ committed: false, refusal }` |
| `dispatchToApp(Machine, event)` from app code (webhooks, `boot.ts`) | yes | input | the returned `{ committed: false, refusal }` |
| effect completion, entry-effect completion | no | output | — |
| `after` send | no | output | — |
| emit → `subscribes` delivery | no | output | — |
| `use()`d machine in an island, `machine()` client machines | no | output | — |

API-route `dispatch` and `dispatchToApp` are doors because a multipart form handler and a webhook receiver both dispatch a parsed request body (`recipes/receiving-webhooks.md` passes `event.data` straight through). In 3.x an event of a machine with no map passes through all three unvalidated, as today. At 4.0 every machine has a map, so all three doors always have a schema to validate against.

The rows that say "no" are not a hole in the requirement. Those events still need a schema at 4.0; it is where their type comes from, and it is never run.

Effect completions and timers for app machines reach the actor through `sendToApp` (`server/app-dispatch.ts`), the unvalidated half of `dispatchToApp`; the exported `dispatchToApp` and the app's bound method validate and then call it. `server/validate-event.ts` is reached from the engine-hash closure through `app-dispatch.ts` and is cut from the measurement as admission code, like the HTTP layer, so a change to how a refusal is built does not reset sessions.

### At the wire

One function, used by all three doors:

```ts
// server/validate-event.ts
export async function validateEvent(
  def: AnyMachineDef,
  event: { type: string; [k: string]: unknown },
): Promise<{ event: EventObject } | { refusal: Refusal }>
```

- `def.events` is `undefined` (3.x, `{} as E`): returns the event as given.
- The map has no entry for the type: throws, naming the machine and the event. `defineMachine` already refuses a chart that names an event its map does not declare (below), so this is reached only for a type no handler names.
- `payload: false` (declared `null`): returns `{ type }`.
- `payload: true` with no schema (a `serverOnly<T>()` event): returns the event as given.
- A schema: `validate(rest)` on the event without `type`, awaited (Standard Schema allows a promise). Success returns `{ ...value, type }`, `type` last so a schema cannot rename the event. A success value that is not a plain object is a thrown error naming the machine and event (a schema bug, not a refusal).
- Failure returns `{ code: 'invalid', issues }`: each Standard Schema issue becomes `{ path, message }` with path segments flattened (`{ key }` → `key`, symbols → `String`), capped at 32 issues.

**A refusal says where it came from.** `Refusal` gains `source: 'schema' | 'guard'`. Every refusal Stator produces carries it; it is optional in the type through 3.x, so a refusal an app writes by hand (a test fixture, a mocked response) still typechecks in a minor, and becomes required at 4.0. `RefusalOf<D>` adds `'invalid'` to the codes of a machine declared with `events()`, since a schema refusal carries that code whatever the machine's own `refusals:` vocabulary is. A guard can call `refuse('invalid')`, the same code a schema failure carries, and a client has to tell "the payload is malformed" from "the machine said no". The door sets `'schema'`; the engine sets `'guard'` on what `refuse` records. The app's `code` vocabulary is untouched. Added in PR 2 with the doors.

**A chart that names an undeclared event fails at definition.** For a machine declared with `events({...})`, `defineMachine` throws when an `on` key, an `after` send, a `subscribes` delivery or a `serverOnly` name is not in the map, listing every missing type. The types catch all of these but a cast and a `subscribes` string; the throw turns what would be a 500 on the first request into a server that does not start. It is skipped for `events()` with no argument, which is what the island strip leaves behind and lists nothing. This is the 4.0 cutover's `known`-versus-map check, brought forward for machines that already use the map; the 3.2 report's step 3 is therefore always empty.

The function does not read `events.schemas`. The config key governs the report and the 4.0 boot check, never what a door does with a request.

In `/__events` it runs after the offered-event gate (`http.ts:850`) and before `withSessionLock` (`http.ts:865`). On a refusal the handler answers **422** with `{ patches: [], directives: [], committed: false, refusal }` and loads nothing. That is the "Schema validation failed" row of the status table in [[refused-dispatch-reasons]]; this spec adds no status and no body shape. What follows from that spec without further work here:

- the client reads it as `{ ok: true, committed: false, refusal }` (`DispatchResult`), fires `stator:dispatch-refused`, and does not fire `stator:dispatch-error`;
- the request logger writes a 422 from `/__events` at `debug`;
- nothing is recorded in the replay cache, because the check runs before the lock. A retry computes the same answer as long as the schema is a pure function of the payload, which is one more reason async refinements that read a database belong in a guard.

Order is the security property: a request learns field-level detail about an event only if its page offers that event to it, on a session machine, and the event is not `serverOnly`. Everything earlier answers as it does today.

Issue messages go to the client verbatim. They are the validator library's messages, or the author's own (`v.email('…')`), and they describe the client's own input. A custom check that puts server data in its message sends it to the browser; the docs say so beside the same warning for `refuse`.

At `/__events` validation runs outside the session lock. In an API route it does not: `dispatch` is called inside the handler, which holds the session lock (`server/api-route.ts:53`), so a slow async schema there holds the lock. Truth rules (duplicates, capacity) stay in guards either way, where they are atomic with the commit.

**The envelope check stops using Zod.** `eventSchema` (`http.ts:133`) is Stator's only import of `zod`. It becomes a hand-written check of the same four facts: the body is an object, `machine` is a string, `event` is an object with a string `type` (other keys kept), and `eventId`, when present, is a string of 1 to 128 characters. A failure is the same 400 with `{ error: 'invalid event payload', detail }`; `detail` becomes one sentence naming the bad field where it was a Zod error dump. The `zod` entry stays in `package.json` until 4.0.

WIRE.md: the "Extra fields on `event` are passed through" sentence gains "unless the machine declares its events with a schema map", the "Per-machine event schemas" bullet under "What's not in the wire protocol" is removed, and the 422 row for a schema failure is confirmed in the status table that [[refused-dispatch-reasons]] adds.

### The validator: bring your own

Decided. Stator consumes schemas only through `~standard`, ships no validator, and re-exports no vendor. There is no `@statorjs/stator/schema`. The options that were weighed:

| | Bring your own (decided) | Built-in, any Standard Schema accepted | Re-export a vendor |
|---|---|---|---|
| A payload-free app | nothing installed | nothing installed | nothing installed |
| An app with payloads | one validator in the app's `package.json`; the scaffold has Valibot there already | nothing installed | nothing installed |
| Who audits the code at the security boundary | a library with years of use and scrutiny | new code, Stator's | the vendor |
| Stator's API and semver | untouched by any vendor's releases | owns a validator and every request to grow it | coupled to the vendor's majors |
| Transforms, coercion, async | whatever the vendor has | built-in: none; vendor: all | the vendor's |
| JSON Schema for agent tools | when the vendor provides it | guaranteed for the built-in only | the vendor's |
| Existing app schemas (a Zod domain model) | reused | reused | reused only if it is that vendor and that major |

Why bring-your-own:

- **Accepting any Standard Schema validator costs a type import.** The cost was only ever in *requiring* one, and hello-world does not: `events({ INC: null })` needs no validator.
- **A validator at the wire is a security boundary.** A mature library has had more scrutiny than a validator written for this spec would have.
- **The JSON Schema argument was the built-in's deciding one, and it rested on a deferred feature.** Agent tools are evidence-gated and unbuilt. The mainstream validators now implement Standard JSON Schema or ship an adapter for it, so the guarantee a built-in bought is mostly available without one.
- **Re-exporting a vendor couples Stator's public API and semver to that vendor's majors.** Astro's Zod re-export is the example: Astro stayed on Zod 3 until Astro 6 moved every app to Zod 4 at once.

A built-in is reconsidered only on evidence before 4.0.

**Reconsidered 2026-12-10, before any of this was built, and kept.** The question was whether a barebones built-in would serve better. What the second look added:

- **The choice is not symmetric.** The doors read only `~standard`, so a built-in can be added in any later minor without touching an app. A built-in that has shipped is public API until a major. Waiting costs nothing.
- **Barebones does not survive this spec's own examples.** The registration sample above uses `pipe`, `minLength`, `maxLength`, `email`, `integer`, `minValue`, `maxValue`, `picklist` and `optional`. A server-template form submits `FormData`, which is all strings, so a number field needs a transform on the first day, and with it the input and output split.
- **The pull toward a built-in is real but small.** Across the examples' event types, payload fields are nearly all `string`, then `number`, `boolean` and `string[]`, so a small validator would cover the shapes, though not the rules. And from 4.0 any app with a payload event must install a validator to use a core feature. One dependency that the scaffold already lists is an acceptable price.
- **Images are not a precedent.** `ImageTransformer` ships with `sharp` as its default, but `sharp` is a vendor library. The matching move here is re-exporting a vendor, rejected above.

**The evidence that reopens it:** if the 3.2 starters and the first real consumer (IndiePub) turn out to use only `object`, `string`, `number`, `boolean` and `optional`, with no rules beyond those, a built-in covering exactly that set is worth a spec before 4.0.

**Valibot is the default, at app level.** Docs and examples use it. `create-stator` copies its templates from `examples/` (`packages/create-stator/index.js`, `FIRST_PARTY`), so "the scaffold lists Valibot" means each example with a payload event has `valibot` in its own `dependencies`. It is never a dependency of `@statorjs/stator`. Stator's tests use a hand-written Standard Schema fake for the engine and door behavior, and `valibot` as a `devDependency` of `packages/stator` for the bundle-content tests, where a real library's tree-shaking is the thing under test.

Facts checked:

- `StandardSchemaV1` is `{ '~standard': { version: 1, vendor, validate, types? } }`; `validate` may return a promise; issues are `{ message, path? }`. Implemented by Zod 3.24+, Valibot 1.0+, ArkType 2.0+.
- The Valibot names used in this spec exist in `valibot@1.5.0`'s type declarations: `object`, `string`, `number`, `boolean`, `pipe`, `minLength`, `maxLength`, `email`, `integer`, `minValue`, `maxValue`, `picklist`, `optional`, `literal`, `array`, `date`, `instance`, `any`, `custom`, `transform`, `isoTimestamp`. `v.object` drops undeclared keys (`strictObject` and `looseObject` are the other two behaviors).
- `valibot@1.5.0` is marked `"sideEffects": false` and its build carries `@__NO_SIDE_EFFECTS__` annotations, which is what the island strip below relies on.
- `zod@^3.23.0` is a dependency of `@statorjs/stator` used in one place, `http.ts:133`. 3.23 predates Zod's Standard Schema support, and an app cannot rely on a transitive dependency anyway.

### The Standard Schema types

Copied into `packages/stator/src/engine/standard-schema.ts`: the `StandardSchemaV1` namespace, about 60 lines of types, with a comment naming the spec version it was copied from.

The alternative is depending on `@standard-schema/spec`. Rejected: Stator ships its TypeScript source (`package.json` `files: ["src"]`), so an app's `tsc` reads Stator's imports, and a types-only package would have to be a real `dependencies` entry to resolve there. That is a new dependency for 60 lines the Standard Schema authors invite copying.

The file is under `engine/` because `engine/events.ts` and `engine/types.ts` import it and the engine imports nothing outside itself. Everything under `engine/` except `describe.ts` is in the engine hash closure (`server/machine-hash.ts:163-164`), and a change to the engine hash resets every app's sessions on that release. A types-only file erases to nothing in the measured bundle, so this file does not move the hash by itself. `engine/events.ts` and the `define-machine.ts` change do, so 3.2 resets sessions once regardless, and the changeset says so.

### Islands

Does the client need the validator? No. It needs the types, and types are erased. Because every `defineMachine` machine carries schemas from 4.0, this has to hold for a machine that *runs* in the browser too, so the strip is built in 3.2.

What the island bundler does today (`build/islands-esbuild.ts:128-187`, `build/machines.ts` `machineImportUse`; the 3.0.0 changelog entry "What an island's script does with a machine import decides what its bundle gets"): for each import of a machine module it reads the importing script. If every use is `dispatch(X, …)` or `X.name`, the import resolves into the `stator-machine-stub` namespace and loads as `export default { name }`. If the script passes the import to `use()`, reads a named export as a value, or reads a property other than `name`, the import resolves to the real file and its code is bundled.

**An island that dispatches to a machine.** Nothing changes. The stub has no schema and no validator, whatever the vendor. `dispatch(DeskMachine, …)` is typed from the real module's types.

**A machine module that is bundled as code.** New in 3.2: the bundler's `onLoad` for a machine module in the `file` namespace (every machine module that is not stubbed) rewrites the module before esbuild sees it.

- *What is removed.* The argument of each call to `events` (the binding imported from `@statorjs/stator/machine`, under any alias or as a namespace member, found the way `bringsDefineMachine` finds `defineMachine`). `events({ REGISTER: v.object({…}), CLOSE: null })` becomes `events()`. Only the argument expression is deleted. No declaration and no import is touched by the rewrite.
- *What goes with it.* The bundler's own tree-shaking then drops what nothing references: the `import * as v from 'valibot'` when no other code in the bundle uses it (this needs the validator's package to be marked side-effect free, which Valibot is), and a module-level `const Register = v.object({…})` that only the map referenced.
- *Schemas declared beside the map.* That second case does not happen unaided. esbuild drops an unused declaration only when it can see its initializer has no side effects, and it honours a library's `@__NO_SIDE_EFFECTS__` marks within one file, not across an import (measured with esbuild 0.28.2 and `valibot@1.6.0`: `const A = v.object({ by: v.number() })`, unused, stays, and Valibot with it). So the rewrite also marks as `/* @__PURE__ */` every call that builds a module-level declaration the map refers to, in the same file, following the declarations those refer to. A mark removes nothing by itself: a schema that a guard or an island still uses stays. The assumption is that building a schema has no side effects. This works for any vendor.
- *What it cannot free.* A schema in another module that the bundle includes for some other reason (a `lib/rules.ts` that holds both a schema and a function the machine's guard calls): the rewrite of that module does not know which of its exports are schemas, so the declaration and the validator stay. A module that holds only schemas is not bundled at all once the map is gone. The docs say to keep schemas in the map, beside it, or in a module of their own.
- *What the browser def has.* `events()` with no argument returns an empty carrier, so `def.events` is `{}`. Nothing in the browser reads it: the engine never validates, and `use()` builds an actor from states and context.
- *How the client still gets the event types.* It never had them at runtime. `use(Cart).send(…)` is typed by `EventOf<typeof Cart>` from the unrewritten source, checked by `stator check` and the editor before any bundling. The rewrite runs on what esbuild loads, after types have done their work.
- *Where it applies.* App islands in `stator dev` and `stator build` alike (one bundler). A machine in a package is rewritten the same way when the app's bundler resolves it, since the rule keys on the resolved file. `build:lib` leaves a `use()`d machine import for the consuming app to bundle (`build/lib-client.ts:19-27`), so it needs no change; a test confirms it.

**An island that references a schema as a value**, to check a form before submit with the same rules the server applies. This keeps working and keeps the validator in the bundle, on purpose.

- The schema lives in a shared module (`lib/rules.ts`, where the registration starter keeps its rule functions today) and both the machine and the island import it. The island's import is its own; the rewrite never sees it.
- Or the machine module exports it (`export const Register = v.object({…})`, used in the map as `REGISTER: Register`) and the island imports `{ Register }` from the machine module. That is a named export read as a value, so the module is bundled as code; the rewrite removes the map's argument, and the `Register` declaration stays because the island references it.
- In both cases the island runs the schema itself (`v.safeParse(Register, fields)`), and the validator is in the bundle because the author put it there. This is where a brought Zod costs its full weight and Valibot costs the functions used.
- `Machine.events` is not a way to reach a schema from an island: in a bundle it is absent (a stub) or empty (stripped). `machineImportUse` reports a read of `.events` on a machine import in an island script as an error at its line, saying to import the schema by name. `stator check` already runs that analysis without bundling (`islandMachineErrors`), so the mistake is caught there, in the dev overlay and at build.

**What the strip does not do.** It does not remove a schema that other code in the machine module uses (a guard that calls `v.safeParse` on it), and it does not touch client `machine()` machines, which have no map.

### Session resets

A machine's hash has two inputs that a schema touches: the bundled code of the machine and every local module it reaches, and the `name@version` of every package its graph reaches (`server/machine-hash.ts:25-32`). Left alone, both would move for a schema: editing one changes the bundled code, and a Valibot patch release changes the package list of every machine with a payload schema.

Decided 2026-12-12: the first stays and the second goes.

- **A schema edit resets that machine's sessions.** The code is measured from the machine as written, map included. A schema is code that decides what gets into a session, so it falls under "sessions never outlive the code that made them" like a guard does. This holds for a schema kept in a shared local file, which is bundled and content-hashed like any relative import.
- **A validator release does not.** Which packages a machine reaches only through its map is learned by bundling it twice more in the same esbuild pass: as written, and with the argument of every `events()` call in its graph removed, using the rewrite the island strip needs. A package the first of those bundles imports and the second does not contributes `name@major` instead of `name@version` (`name@0.minor` below 1.0). A package that other machine code also reaches, such as a validator a guard calls, keeps its full version.
- **A machine with no `events()` call hashes exactly as it does today**, since both measurements are the same. Adopting the map moves that machine's hash once, as any edit to it would.

What this accepts:

- A validator minor or patch that changes what an unchanged schema admits does not reset sessions. The assumption is that the validator follows semantic versioning, so a change in behaviour arrives in a major, and the major is in the hash.
- A loosened schema, or an edit to one that changes nothing it admits, resets sessions it did not need to. The policy already permits over-reset and forbids a missed one (the sibling-machine rule in the same file).

Settled in PR 4:

- **One esbuild invocation, three bundles per machine.** The bundle the hash digests is unchanged, so a machine with no `events()` call has the hash it had. The two comparison bundles are never digested; they exist to be compared with each other. Measured on the examples: about 10 ms for five machines, up from about 3 ms.
- **The comparison is of output imports, not of the import graph.** The graph (`metafile.inputs`) lists `import * as v from 'valibot'` whether or not anything uses it, so it cannot tell the two bundles apart. Both comparison bundles treat a package as free of side effects, so an import with nothing left using it is dropped; a package imported for its side effects alone is then absent from both and keeps its full version.
- **A schema declared beside the map is freed** by the same `/* @__PURE__ */` marks the island strip adds (under "Islands"), so `const Add = v.object(…)` in the machine file does not keep the validator at its full version.
- **A schema in a shared module that is bundled for another reason is not.** That validator keeps its full version, so a patch release of it resets that machine's sessions. This errs toward a reset, which the policy permits.

### JSON Schema for agent tools

Brief, because the feature is deferred. A tool list reads one schema per key from `def.events`. Its JSON Schema comes from the vendor's Standard JSON Schema support, `schema['~standard'].jsonSchema`, when the vendor provides it. Stator guarantees nothing: a schema without it yields `{}` (the agent-tools spec's existing rule for an unschematizable member), and `null` is `{ type: 'object' }`. Zod 4.2+ and ArkType 2.1.28+ implement the interface on the schema; Valibot provides it through `toStandardJsonSchema()` in `@valibot/to-json-schema` (the export exists in 1.8.0). Whether a Valibot app wraps its schemas or the tools pass does is [[agent-tools-from-the-state-graph-the-webmcp-skin]]'s question. 3.2 builds nothing for this beyond `def.events`.

### The requirement: 3.2 to 4.0

From 4.0, every event on a `defineMachine` machine is declared in the `events()` map with a schema or `null`. No line is drawn at the wire: an effect completion needs an entry as much as a form submit does. So there is no calculation over which events a route offers. The question per machine is only "is every event in the map".

One config key, beside `events.gate`:

```ts
// config.ts
events?: {
  gate?: 'enforce' | 'warn' | 'off'
  maxBytes?: number
  /** Every defineMachine event declares a schema. Default 'warn' in 3.x, 'require' at 4.0. */
  schemas?: 'off' | 'warn' | 'require'
}
```

| | `off` | `warn` (3.2 default) | `require` (4.0 default) |
|---|---|---|---|
| `stator build` | silent | silent | fails, through the check it runs first |
| `stator dev` boot | silent | the report, once at boot, and again after a machine edit only if the list changed | the report as errors; dev keeps serving, like its other diagnostics |
| `createApp` (`stator start`, tests) | silent | silent | throws, with the report |
| `stator check` | nothing | nothing | a machine that declares its events as a type only is an error at its file |
| the three doors | validate what has a schema | the same | the same |

`stator check` stays static in every mode: it never imports a machine module. Under `warn` and `off` it says nothing, and the report, which needs loaded defs, appears at dev boot only.

**Under `require`, `check` enforces it from types** (decided 2026-12-13; `build` runs `check` first, so it fails too). An app that asked for `require` would otherwise check and build cleanly and then refuse to start, which puts the failure at deploy. `check` already holds a TypeScript program, and the brand on every member of an `events()` union is exactly what tells it from a hand-written one, so `typeOnlyMachines` (`cli/commands/check.ts`) reads the default export's event type of each file directly under `machines/` and reports a union with no brand. Two limits: a machine that passes no `events` at all has the bare `{ type: string }` and is not reported (a type cannot say whether its chart handles anything; `createApp` still throws for it at start), and only discovered machine files are read. `check` loads `stator.config.ts` to learn the mode, which it did not do before; `build` already did.

**The report.** Computed from the machines `discoverMachines` loads, by one pure function:

```ts
// server/event-schema-report.ts
export function eventsWithoutSchema(defs: readonly AnyMachineDef[]): Array<{ machine: string; map: boolean; events: string[] }>
```

For each def:

1. `known` = the event types the def names as data: every key of every state's `on` and of the machine-level `on` (this is `describeMachine(def).events`, the same set `/__events` already uses for its "handles no event" 400, `http.ts:45-53`), plus each `after` entry's `send.type`, each `subscribes` entry's `dispatch` type, and each `serverOnly` name.
2. If `def.events` is `undefined`, the machine declares its events as a type only: every type in `known` is listed, under one line that names the machine and says to move it to `events()`.
3. Otherwise the list is `known` minus the keys of `def.events`.
4. A machine with nothing listed is left out. Output is one line per machine with its event types, sorted, and a count.

For a machine that uses `events()`, step 3 is nearly always empty: `on` keys, `after` sends and `serverOnly` are typed against the map's union, so a missing entry is already a compile error. The one untyped source is a `subscribes` entry's `dispatch`, which is a plain string (`engine/types.ts:265`); a delivery name with no entry and no handler shows up here and nowhere else. In practice the 3.x list is "machines still on `{} as E`, with the events each will need to declare", and at 4.0 the same function is the runtime backstop for what a cast, a JavaScript machine or a `subscribes` typo slips past the types.

**What the report cannot see.**

- *A member of a hand-written union that no chart handles.* The type is erased, and nothing in the def names it. Such an event can never commit, and it disappears when the machine moves to a map.
- *An effect's completion type, as such.* It is returned from inside a closure. It is seen only because the chart handles it, which it must for the completion to do anything.
- *A machine that is not discovered.* `discoverMachines` loads the default export of each file directly under `machines/` (`server/discovery.ts:50-55`). A `defineMachine` machine defined elsewhere and run only through `use()` in an island, a named export, and a machine a factory returns are not in the report. At 4.0 they are covered by the type and by `defineMachine` itself, not by the report.
- *Whether a schema checks anything.* `v.any()` and `v.custom(() => true)` are schemas. The report counts entries; it does not grade them. A schema whose output is not an object is found the first time it validates, not at boot.
- *Anything at `stator check`.* By decision.

**What the build would have to do.** `stator build` hashes machine files with esbuild and never runs them; it imports a machine module only to stub one for an island (`machineName`) or when a package island dispatches. Reporting at build would mean importing every machine module under `dist/machines`, which runs their top-level code, and a module that opens a database at import would fail there. That is why the 3.x report is at dev boot only, and why the choice between importing machines and reading the `events()` call statically is left to the 4.0 cutover.

**The 4.0 cutover, to record in ROADMAP's major-cutover ledger when 3.2 ships:**

- `events.schemas` defaults to `require`. `warn` and `off` remain as switches.
- `{} as E` is removed. The `events:` key of `defineMachine` accepts only what `events()` returns (a type error otherwise, keyed on the brand), and `defineMachine` throws for an `events` value that carries no map. A machine that handles no events may omit the key.
- `defineMachine` (not only the report) checks that every type in `known` has an entry, so an undiscovered machine is covered. Built in 3.2 for machines that use `events()`; at 4.0 it applies to every machine.
- `Refusal.source` becomes required in the type.
- Client `machine()` is exempt and reaches the engine through an internal entry.
- The three doors need no change: every machine has a map, so every event they see has a schema or `null`.
- The `zod` dependency is removed. Not before: an npm-hoisted app may be importing it by accident.
- There is no `unchecked` to remove.

### Where each piece lives

| Piece | File |
|---|---|
| Standard Schema types | `packages/stator/src/engine/standard-schema.ts` (new, types only) |
| `events`, `serverOnly`, `EventsOf`, the brand | `packages/stator/src/engine/events.ts` (new), `engine/index.ts` |
| `def.events`, `EventDef`, `EventInputOf`, `BrowserEventOf` | `engine/types.ts`, `engine/define-machine.ts` |
| `declared` on the description | `engine/describe.ts` |
| `validateEvent` | `packages/stator/src/server/validate-event.ts` (new) |
| the three doors | `server/http.ts`, `server/api-route.ts`, `server/routing.ts`, `server/app-dispatch.ts`, `server/create-app.ts`, `server/boot.ts`, `server/dev.ts`, `server/dev-native.ts`, `server/effects.ts`, `server/timers.ts` |
| hand-written envelope check | `server/http.ts` |
| the report | `packages/stator/src/server/event-schema-report.ts` (new), `server/dev-native.ts`, `server/create-app.ts` |
| config | `config.ts` (`start.ts` already passes the whole `events` object through, `cli/commands/start.ts:113`) |
| island strip | `build/islands-esbuild.ts`, `build/machines.ts` |
| hash without the map's packages | `server/machine-hash.ts`, sharing the strip's rewrite |
| wire doc | `WIRE.md` |
| the default validator | each example's `package.json`; nothing in `packages/stator/package.json` `dependencies` |

There is no `src/schema/`, no `exports["./schema"]`, no change to `BROWSER_SAFE` in `build/lib-client.ts`, and no `build/event-coverage.ts`.

## Alternatives Considered

- **A built-in validator at `@statorjs/stator/schema`** (this spec's first recommendation). Rejected in the decision record, for the reasons under "The validator: bring your own". Reconsidered and kept on 2026-12-10; that section names the evidence that would reopen it.
- **Re-exporting a vendor** (Zod or Valibot as `@statorjs/stator/schema`). Rejected: it couples Stator's public API and semver to that vendor's majors, as Astro's Zod re-export did, and pins every app to Stator's choice of major.
- **A wire-only requirement line** (4.0 requires a schema only for events a page offers; this spec's first draft, with a coverage calculation over `build/offered-events.ts`). Superseded by the decision record. The line needed an analysis that over-counted (the offered list is by event type, not by machine), left effect completions on a second, untyped-at-runtime tier with `unchecked<T>()`, and kept `{} as E` alive forever. "Every event has a schema" needs no analysis and has one tier.
- **`unchecked<T>()` as a 3.x bridge.** Rejected under "Declaring events".
- **Pass the map straight to `events:`** (`events: { REGISTER: v.object(…) }`). Rejected: `defineMachine` would need `E` computed from a second shape of the same key, in the generic signature whose inference already needs `NoInfer` on every interior position. The helper leaves the signature alone.
- **A `schemas:` key beside `events: {} as E`.** Rejected: the type is then asserted, not inferred, and the two can disagree, which is today's problem with a validator attached.
- **One schema for the whole union** (`events: v.variant('type', […])`). Rejected: no per-event lookup, no per-event JSON Schema and no "which events are declared" without vendor introspection.
- **Validate in the engine's `send`.** Rejected: it makes `send` async or forbids async validators, runs the validator in the browser for `use()`d machines, and re-parses outputs on internal deliveries.
- **Validate every delivery, internal ones too.** Rejected for the double-parse problem, and because an effect's completion is typed against the output by the effect's own return annotation.
- **Hand the machine the input and keep validation as a check only.** Rejected: undeclared keys reach `ctx[ev.field]`-style code, and a schema with a default or transform would type the handler with a value it never receives.
- **Require input and output to be the same type.** A real fallback if the brand proves fragile, but it bans defaults, coercion and transforms, which every schema here could otherwise use.
- **HTTP 200 for a schema failure** (this spec's first draft). Superseded by the decision record here and in [[refused-dispatch-reasons]]: a response that carries a refusal is a 422, and the client transport reads it.
- **Generate schemas from the TypeScript union at build** (the agent-tools build pass, promoted to a validator). Rejected: the wire check would depend on a build step that dev, `createApp` and tests would each have to reproduce, and it cannot express a length or a pattern.
- **Depend on `@standard-schema/spec`.** Rejected under "The Standard Schema types".
- **Compute the report in `stator check`.** Rejected in the decision record: `check` would have to import machine modules, and it is static.
- **Leave schemas in `use()`d machines until an island pays for it** (the first draft). Superseded: once every machine carries schemas, every island that runs one pays.
- **Strip by replacing each schema with `null`, keeping the keys.** Rejected: nothing in the browser reads the keys, and an empty call is the smaller rewrite.

## Open Questions

- **What do `warn` and `off` mean at 4.0?** The record keeps them as switches and also removes `{} as E`. As specified, the switch governs the build and boot check only, and the type removal is unconditional, so a 4.0 app set to `off` can still boot a machine that no longer typechecks. If the switches are meant to let an app upgrade to 4.0 first and migrate after, the type has to keep accepting `{} as E` under a deprecation; if not, `off` at 4.0 does almost nothing. Needs a decision before the 4.0 PR, not before 3.2.
- **When does the `serverOnly` list go?** Decided 2026-12-14: the `serverOnly: [...]` key of `defineMachine` is marked `@deprecated` in 3.2, pointing at the map's `serverOnly<T>()` and `serverOnly(schema)`. It keeps working unchanged through 3.x, since a machine still on `{} as E` has nowhere else to say it, and naming a type in both places stays allowed. It is removed in a later major, 4.0 or 5.0; which one is open, and it cannot be before `{} as E` itself is gone. `def.serverOnly`, the set a def carries, is not deprecated: the map's marks are folded into it and `/__events` reads it.
- **How `stator build` and `stator check` enforce the requirement at 4.0.** 3.2 enforces `require` in `check` from types (under "The requirement"), which covers a type-only union. Left for 4.0: a machine that passes no `events` and handles events, which the types cannot see; either `defineMachine` throwing for it is enough, or `build` imports machines.
- **Client-side reuse.** An island that runs a schema before submit gets the vendor's issue shape, not the 3.1 `RefusalIssue` shape. A small vendor-neutral helper over `~standard.validate` (`issuesOf(schema, value)`) may be wanted in `@statorjs/stator/client`; wait for the starter to show it.
- **Descriptions for agent tools** on a map (JSDoc on keys, read by a small AST pass, or the vendor's own metadata). Belongs to the agent-tools spec.
- **Server-template forms** (`on:submit` collecting `FormData` into a schema'd event). FormData is all strings. Decided 2026-12-13: the event's schema is the canonical contract (`seats` is a number), and turning form strings into it is the form door's job, so a coercing schema is never the one an event declares for the sake of a form. How the door decodes is open: a per-event decoder that runs before the schema (works with any validator), or a generic one driven by the schema's JSON Schema where the vendor exports it. Showing issues without an island is also open. See the same question in [[refused-dispatch-reasons]].
- **The event gate is by event type, not by (machine, type).** `build/offered-events.ts` lists the types a route's UI sends, and `/__events` accepts any session machine by name that handles an offered type. Tightening it is separate roadmap work, recorded in ROADMAP, and nothing here depends on it.

## Implementation Notes

Depends on [[refused-dispatch-reasons]] (the client reading 4xx bodies, the `Refusal` type, the envelope field and its 422), which shipped in 3.1.0, so nothing here is blocked. Line references into `server/http.ts` and `server/machine-hash.ts` were rechecked at 3.1.0 on 2026-12-10; the others are as read on 2026-11-22 and need a second look as each PR starts.

**PR 1 — types and the carrier (M). Built.** `engine/standard-schema.ts`, `engine/events.ts` (`events`, `serverOnly`), `engine/types.ts` (`events`, `EventDef`, `EventInputOf`, `BrowserEventOf`), `engine/define-machine.ts` (read the carrier; fold the map's `serverOnly` types into the def's set), `engine/describe.ts` (`declared`), `engine/index.ts`. Starts with the brand spike. Tests: `tests/event-schemas.test-d.ts` (inference from a map; `null`; `serverOnly<T>()` and `serverOnly(schema)`; input vs output with a transforming fake schema; `OnMap` narrowing; effect completion typing; `{} as E` unchanged; a client `machine()` unchanged), `tests/event-schemas.test.ts` (`def.events` populated, `undefined` without a map; a `serverOnly` entry is in `def.serverOnly`; the engine never calls `validate`), `tests/describe-machine.test.ts`, `tests/engine-hash.test.ts` (the pinned input list gains `engine/events.ts`). Changeset: minor; engine hash moves, sessions reset once.

**PR 2 — the three doors (M). Built.** A refusal says where it came from (`source`, under "At the wire"). `server/validate-event.ts`, `server/http.ts` (the call site; the hand-written envelope check replacing `eventSchema` and the `zod` import, dependency left in `package.json`), `server/api-route.ts`, `server/routing.ts`, `server/app-dispatch.ts` (an internal unvalidated entry for `effects.ts` and `timers.ts`), `server/create-app.ts`, `server/boot.ts`, `server/dev.ts`, `server/dev-native.ts` (the bound `dispatchToApp` types), `server/effects.ts`, `server/timers.ts`, `WIRE.md`. Tests: `tests/event-schemas-wire.test.ts` (invalid → 422 with the envelope, `refusal.code === 'invalid'`, issues, and the actor's commit count unchanged; valid → output reaches the guard with extra keys gone; `null` drops every key but `type`; an unoffered or `serverOnly` event gets its 403 with no issues, whether it is named in the list or marked in the map; a fake with an async `validate`; the issue cap; a type missing from a present map throws), `tests/http.test.ts` and `tests/http-hardening.test.ts` (each malformed-envelope case keeps its 400 under the hand-written check; a machine with no map answers byte-identically to 3.1), `tests/runtime-dispatch.test.ts` (API route), `tests/app-machine-events.test.ts` (`dispatchToApp` validates, a `serverOnly(schema)` event included, and passes a `serverOnly<T>()` event through; an effect completion and an `after` send with a transforming schema are not re-parsed), `tests/events-idempotency.test.ts` (a schema refusal is not recorded and a retry answers the same 422).

**PR 3 — report and config (S). Built.** `server/event-schema-report.ts`, `config.ts`, `server/dev-native.ts` (at boot and on a changed list), `server/create-app.ts` (`require` throws). `build/build.ts` is not touched. Tests: `tests/event-schema-report.test.ts` (a `{} as E` machine lists its handled, `after`, `subscribes` and `serverOnly` types; a mapped machine lists nothing; a mapped machine with a cast-in handler lists that type; a machine with no events is left out; app and session machines alike), `tests/build.test.ts` (the build prints nothing about schemas in any mode and imports no machine for it), `tests/dev-native.test.ts`, `tests/check.test.ts` (`check` prints nothing about schemas and imports no machine).

**PR 4 — the strip, for islands and for the hash (M). Built.** `build/islands-esbuild.ts` (the `onLoad` rewrite for machine modules in the `file` namespace), `build/machines.ts` (locating `events(…)` calls by import; the `.events` read error in `machineImportUse`). `packages/stator/package.json` gains `valibot` under `devDependencies`. Tests beside `tests/island-machine-leaks.test.ts` and `tests/island-machine-use.test.ts`: a dispatch-only island contains no schema source and no Valibot; a `use()`d machine with an inline map contains neither and still runs its transitions (`tests/dev-island-machine-use.test.ts` for the dev bundle); a `use()`d machine with a hoisted `const` schema contains neither; an island importing a schema from `lib/` contains it and Valibot; an island importing a named schema export from the machine module contains it and Valibot, and the map argument is still gone; `Machine.events` in an island script is an error at its line, in the bundler and in `stator check`; `tests/lib-islands-publish.test.ts` and `tests/library-islands-consume.test.ts` for a package machine. For the hash (under "Session resets"): `server/machine-hash.ts` takes its package list from the stripped measurement; tests beside `tests/engine-hash.test.ts` and the machine-hash tests: a schema edit moves the hash, in the machine file and in a shared local file; a validator patch and minor do not, a major does; a validator that a guard also calls keeps its full version; a hoisted `const` schema does not keep it; a machine without `events()` has the hash it had before. Ships in 3.2 with PR 1, so no machine that adopts the map is ever hashed the old way. Depends on PR 1 only.

**PR 5 — examples (M). Built.** Every example declares its events with `events()`, so the 3.2 scaffolds boot with an empty report. `valibot` is in the `dependencies` of each example with a payload event a page or handler sends, which is all of them but `minimal`. Events that only the engine raises or a subscription delivers are `serverOnly<T>()`, which covers every event of every app machine in the examples, and the `serverOnly` lists are gone. Guards drop the `typeof` checks a schema now makes; tests that fed a malformed payload straight to an actor assert the 422 at the wire instead. `examples/registration`: the rule functions in `lib/rules.ts` are replaced by `lib/schemas.ts`, a module of schemas and the constants they use; `machines/desk.ts` declares its events with them and its guards keep only the truth rules; the form island runs the field schemas with `v.safeParse`; the roster's events are `serverOnly<Registration>()` and it no longer re-runs the shape rules. `examples/weather/lib/view-mode.ts`, a machine an island runs with `use()`, has an all-`null` map. `create-stator` fetches its templates from `main`, so this merges when 3.2 is released, not before; `STATOR_RANGE` moves with the release as usual.

**PR 6 — docs, and the demo store (M). Built.** `apps/store` moved to `events()`; `apps/landing`'s demo cart is left on a type-only union, since its source is shown on the home page. Docs under `apps/docs/src/content/docs/`: `guides/dispatching-events.md` (replace "What arrives is JSON, not your event type"), `guides/forms-and-inputs.md`, `concepts/events-and-dispatch.md`, `reference/machine.md` (`events()`, the input/output rule), `reference/config.md` (`events.schemas`), `guides/client-components.md` (what an island bundle gets, referencing a schema as a value), `guides/api-routes.md`, `recipes/receiving-webhooks.md`, `recipes/server-only-events.md`, `guides/testing.md`, and the tutorial pages that build desksmith's machines. ROADMAP: the Primitives entry, the agent-tools note, the 4.0 ledger lines above, the per-(machine, type) gate as future work.

**4.0 (M).** Flip the default to `require`; remove `{} as E` from `defineMachine`'s types and add the runtime throw and the `known`-versus-map check in `engine/define-machine.ts`; the internal entry for `client/machine.ts`; drop `zod` from `package.json`; `guides/upgrading-to-4.md`. No `unchecked` to remove. Tests: the type tests flip (`{} as E` is an error), `tests/client-machine-node.test.ts` (client machines unaffected), `tests/root-export.test.ts`. Blocked on the `warn`/`off` open question.

## Decision record (2026-11-22, Tony)

- 4.0 is planned, and requiring a schema for every event that crosses the wire is its reason. The other parked cutovers ride it: the old `reads` names, the 1 MiB default body limit, the `zod` dependency, the root `media/` dir.
- `stator check` stays static. Coverage is computed at `stator build` and at dev boot, not in `check`.
- A schema failure answers 422 with the refusal body, not 200 (see the decision record in [[refused-dispatch-reasons]]).
- **The validator (supersedes "The validator question" and "The built-in" above).** Bring your own Standard Schema validator. Stator ships no built-in and re-exports no vendor. Valibot is the default in docs and scaffolds, listed in the scaffold's `package.json`. `events({ INC: null })` needs no validator, so a payload-free app installs nothing. A built-in is reconsidered only on evidence before 4.0. The body of this spec still describes the built-in and needs revising to match: PR 2 (the built-in validator) is dropped, and the JSON Schema for agent tools comes from the vendor's Standard JSON Schema support.
- **Rollout.** `events.schemas` defaults to `warn` in 3.2 (not `off`), `require` at 4.0.
- **Every event gets a schema (supersedes "Migration: 3.2 to 4.0" above).** From 4.0 every event on a `defineMachine` machine is declared in the `events()` map with a schema or `null`; `{} as Events` and `unchecked<T>()` are removed. No line is drawn at the wire for the requirement, so no coverage calculation over offered events is needed: the `warn` list is the events without a schema. Validation still runs once, where an event enters from outside (`/__events`, API-route `dispatch`, `dispatchToApp`), so those two doors always have a schema to validate against. Engine-raised events (effect completions, timers, emits) are not re-validated. Client-only `machine()` machines are exempt. Consequence: stripping schemas from `use()`d machines in island bundles moves into 3.2 rather than being deferred. In 3.2 `unchecked<T>()` may still be needed as the bridge; decide when the body is revised.
- The event gate's offered list is by event type, not by machine. Making it per (machine, type) is future work recorded in ROADMAP.
- **`zod`.** The envelope check in `server/http.ts` becomes a hand-written check in 3.2; Stator takes no validator dependency of its own. The `zod` entry stays in `package.json` until 4.0 (a hoisted install may be importing it by accident). Valibot is an app-level dependency only.
- Body revised 2026-11-22 to match this record.
- **The report is at dev boot only in 3.x.** `stator build` does not import machine modules today, and making it do so is part of deciding how `build` and `check` enforce the requirement at 4.0. PR 3 therefore does not touch `build/build.ts`.
- **No `unchecked<T>()`.** A machine moves to `events()` whole.
- **`serverOnly<T>()` for events the browser may not send**, named for the existing concept and not `internal`. `serverOnly<T>()` is typed with no validator (effect completions, timers, emit deliveries, and anything server code raises from data it already trusts); `serverOnly(schema)` adds validation at API-route `dispatch` and `dispatchToApp` for a server-only event built from outside data. Both are refused at `/__events` with the existing 403. Body revised to match; PR 1 adds `serverOnly` to `engine/events.ts` and folds marked types into the def's `serverOnly` set; PR 2 needs no new refusal path.

## Decision record (2026-12-10, Tony)

- **The validator stays bring-your-own.** Asked again whether Stator should write a barebones validator of its own, before any of this was built. Kept as decided on 2026-11-22, for the reasons added under "The validator: bring your own": a built-in can be added in a later minor and cannot be removed before a major, a barebones one would need rules and transforms from its first release, and nothing has used `events()` yet. That section names the evidence that would reopen the question.
- **The session reset from a schema edit or a validator bump is decided in 3.2**, not left open past it. Decided on 2026-12-12, differently from the recommendation made here; see that record.
- The body now matches both records. Corrected in this revision: the report is at dev boot only in 3.x (a success criterion, the build paragraph, the file table and PR 3 still had it at `stator build`, which the 2026-11-22 record's later entry supersedes); `serverOnly` is in the `events()` signature and in PR 1's and PR 2's lists; the dependency on 3.1 is met.

## Decision record (2026-12-12, Tony)

- **A schema edit resets sessions; a validator release short of a major does not.** The 2026-12-10 recommendation was to measure the whole hash with the `events()` argument removed. Turned down: giving up the reset when a schema is tightened leaves sessions holding what the old schema admitted, and that is an exception to the hash policy. Chosen instead: the code is measured with the map in, and only the package list is taken with it out. Specified under "Session resets".
- **The assumption this rests on** is that Valibot follows semantic versioning and does not change what a schema admits outside a major release. The validator's major version stays in the hash so that such a release does reset sessions.
- The work is in PR 4, which now covers the hash as well as islands. PR 1 no longer waits on this.

## Decision record (2026-12-13, Tony)

Taken from a check of 3.2 against a later direction: a language-neutral resource protocol in which a service publishes its state, links and state-gated actions as typed representations, with event schemas as the input schemas of its actions. That protocol is not specified here. These are the points that touch 3.2.

- **A def holds an object per event** (`def.events.X = { schema, payload, trust }`), not a schema or a sentinel. Labels, descriptions, a risk level, versions and `$id`s all need somewhere to live on an event, and an object can gain fields without the def changing shape. PR 1 was reworked before it merged. `payload` is an addition to the shape as decided: `schema: null` cannot by itself tell "no payload" from `serverOnly<T>()`.
- **The report lists events that are not declared, and says so.** An event declared with `serverOnly<T>()` has no schema and is not listed; the wording is "not declared in an events() map", and the footer names the three ways to declare one, so nobody adds a validator to an event only the server sends in order to clear the list.
- **What "every event has a schema" means at 4.0: every event an outside caller can send, if it has a payload, has a runtime schema.** In the table under "Declaring events" that is every `trust: 'client'` row with `payload: true`, and the map's entry forms already guarantee it: the only entry with a payload and no schema is `serverOnly<T>()`, which is `trust: 'server'`. Such an event is declared and typed, and needs no runtime schema, because the wire refuses it and the only senders are the app's own server code. The server-side doors (API-route `dispatch`, `dispatchToApp`) do accept it, unvalidated, as the origin table says; "outside caller" is the line, not "any door".
- **A `trust: 'server'` event is never offered as an action** in a published representation. It cannot be sent from outside, so listing it would be wrong. A tool list or representation reads `def.events` and takes the `trust: 'client'` entries.
- **A refusal says whether a schema or a guard made it** (`source`), in PR 2. The app's codes stay its own.
- **The declared schema is the canonical wire contract; form decoding is a door concern.** Recorded under Open Questions, where the mechanism is still open.
- **The internal envelope stays as it is.** `/__events` keeps `{ machine, event: { type, ...payload }, eventId }`. A protocol action would be a separate door with its own body (the payload alone, the action named by its URL), calling the same `validateEvent`.
- **The validator stays bring-your-own.** A protocol tier that publishes JSON Schema would require a schema that can export one, or an explicit JSON Schema beside it. If that becomes a core story, native export is an argument for Zod 4 as the documented default; not changed now.
- **Not 3.2, recorded so they are not rediscovered:** the published profile of a machine should be the typed output of its selectors, which are already the only view templates and peers get, not a schema of its context. A guard that can run without a payload should say so explicitly, not be detected from its arity. A resource such as "alert 42" needs a machine keyed by an entity id, with an addressable URL, a persisted snapshot, one writer per instance and auth that is not a browser session; Stator has session and app machines only, and this is a feature for its own spec.
- **For a later door, not 3.2.** Undeclared keys are dropped, not refused, which is the tolerant default: a newer client's extra field does not fail against an older server, and the cost is that a misspelled optional field vanishes silently. A per-event strict option may be wanted for high-risk actions. And on `/__events` a 403 means "this page does not offer the event", which is session gating; on a protocol action door, "defined, but not accepted in the current state" is closer to a 409.
- **`sendToApp` stays internal.** It is the unvalidated half of `dispatchToApp`, for events the engine raises. It is exported from no public entry, and a test holds it there.
- A `--strict-events` flag on `stator check` was considered as a progress gauge for 4.0 and not added.
