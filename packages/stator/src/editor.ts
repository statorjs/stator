/**
 * The editor contract: types the Stator language server reads from the
 * PROJECT's own install of `@statorjs/stator`, never from the copy bundled in
 * the editor extension.
 *
 * The extension updates on its own schedule while each project pins a Stator
 * version, so anything the editor shows about Stator's API must come from the
 * project. The language server checks whether the installed package exports
 * this subpath. When it does, every `.stator` file's virtual code types the
 * `Stator` macros from `StatorMacros` here, so a project on any release sees
 * exactly that release's surface, and a renamed or removed macro is a type
 * error only in the releases that removed it. When it does not (releases
 * before this subpath existed), the server falls back to a frozen copy of the
 * shape those releases had.
 *
 * Keep this module type-only. Changing `StatorMacros` changes what the editor
 * accepts for projects on this release and later, and nothing else.
 */

import type { AnyMachineDef, KeySchema, MachineAt } from './engine/index.ts'
import type { PageRequest, RouteRequest } from './server/routing.ts'
import type { HandleOf, StatorIntrinsicElements } from './template/index.ts'

/** The `Stator.*` macros a `.stator` frontmatter can use. The compiler
 *  rewrites each one; these types are what the editor checks them against. */
export interface StatorMacros {
  /** A component's props, typed by `P`. */
  props<P>(): P
  /**
   * A route's machine bindings, one per machine, in order.
   *
   *     const [cart, products] = Stator.machines([CartMachine, ProductsMachine])
   *
   * A machine with a key is named by one of its instances, and which one is
   * the request's to say. So the machines are then a function of the request:
   *
   *     const [staff, customers] = Stator.machines((request) => [
   *       StaffMachine,
   *       OrgCustomers.at(request.params.org),
   *     ])
   *
   * The function runs before the rest of the frontmatter, so that every
   * instance it names is ready when the page renders. It is given the request
   * and uses nothing else the frontmatter declares.
   *
   * A shared machine whose `access` rule reads the claims is not readable
   * until the page has asked `Stator.request.canReach(machine)`.
   */
  machines<const T extends readonly (AnyMachineDef | MachineAt)[]>(
    machines: T | ((request: RouteRequest) => T),
  ): {
    -readonly [K in keyof T]: T[K] extends MachineAt<infer D extends AnyMachineDef>
      ? HandleOf<D>
      : T[K] extends { key: KeySchema }
        ? NameAnInstance
        : T[K] extends AnyMachineDef
          ? HandleOf<T[K]>
          : never
  }
  /** A directive a parent forwarded onto this component (`on:*` only). */
  forwarded(name: `on:${string}`): (() => unknown) | undefined
  request: PageRequest
  response: {
    status: number
    headers: Headers
    // biome-ignore lint/suspicious/noExplicitAny: matches the bundled shape
    cookies: any
    /** Hand this request to the next route that matches, and stop. */
    pass(): never
    /** Answer 404 and stop. */
    notFound(): never
    /** Send the visitor to a path on this site and stop: 302 for a move that
     *  may change, 301 for one that will not. */
    redirect(to: `/${string}`, status: 301 | 302 | 303 | 307 | 308): never
    redirect(to: string, status: 301 | 302 | 303 | 307 | 308, options: { external: true }): never
  }
}

declare const NAME_AN_INSTANCE: unique symbol

/** What `Stator.machines` gives for a machine with a key named without one. */
export interface NameAnInstance {
  readonly [NAME_AN_INSTANCE]: 'This machine has a key: name one of its instances with Machine.at(key)'
}

/** The intrinsic elements the editor's JSX namespace extends. */
export type { StatorIntrinsicElements }
