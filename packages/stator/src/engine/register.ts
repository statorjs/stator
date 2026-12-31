/**
 * What an app tells the framework about itself, once, for its types. An app
 * adds to it from a declaration file:
 *
 *     declare module '@statorjs/stator/machine' {
 *       interface Register {
 *         claims: { userId: string; role: 'admin' | 'member' }
 *       }
 *     }
 *
 * `claims` is the shape of a session's claims. With it said, every place
 * that reads claims is typed by it and needs no type written at the call:
 * `sender()`, a flow's `who.claims()`, `request.claims()`, an `access` rule's
 * parameter, `setClaims` and `endSessions`.
 */
// biome-ignore lint/suspicious/noEmptyInterface: an app adds to it by declaration merging
export interface Register {}

/** The app's claims as it registered them, or `unknown` when it has not, in
 *  which case a call names the type itself: `sender<Staff>()`. */
export type Claims = Register extends { claims: infer C } ? C : unknown

/** The claims an `access` rule is handed: the registered type or `undefined`
 *  for a visitor with none. `any` when nothing is registered, so a rule can
 *  write its own type on the parameter. */
// biome-ignore lint/suspicious/noExplicitAny: with no registered type the rule names its own
export type AccessClaims = Register extends { claims: infer C } ? C | undefined : any

/** The registered claims, or `never` when there are none. For an API that
 *  must be told the claims type one way or the other. */
export type RegisteredClaims = Register extends { claims: infer C } ? C : never
