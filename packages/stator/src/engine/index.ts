/**
 * Stator's custom isomorphic state-machine engine. Public surface.
 *
 * Lean feature set (inline transitions, typed events), runs identically
 * server- and client-side.
 */

export type {
  Actor,
  AnyActor,
  CreateActorOptions,
  ResolvedHelpers,
  SendResult,
} from './actor.ts'
export { createActor } from './actor.ts'
export { collectionPeer, collectionPeersOf } from './collection-peer.ts'
export type { DefineMachineConfig } from './define-machine.ts'
export { defineMachine, settlePeers } from './define-machine.ts'
export type {
  MachineDescription,
  StateDescription,
  TransitionDescription,
} from './describe.ts'
export { describeMachine } from './describe.ts'
// `CHECKED` and `SameAsOutput` appear in the type of every machine declared
// with `events()`. A library that emits declarations for a machine it exports
// has to name both: `SameAsOutput` is found from here, and the key needs
// `import { type CHECKED }` in the machine's file, because a declaration can
// only name a symbol its file imports.
export type {
  CHECKED,
  EventEntry,
  EventMap,
  EventsOf,
  PayloadSchema,
  SameAsOutput,
  ServerOnly,
} from './events.ts'
export { browserAllowed, events, serverOnly } from './events.ts'
// What is between machines is written on the server: `defineFlow`, `to`,
// `end` and `Session` are the server entry's. A machine names a session in
// an event's payload, so the type is here.
export type { SessionRef } from './flow.ts'
export {
  type CheckedKey,
  checkKey,
  type InstanceKey,
  instanceId,
  isMachineAt,
  type KeySchema,
  keyOf,
  type MachineAt,
  type MachineAtKey,
  machineNameOf,
  type NamedMachine,
} from './instance.ts'
export type { AccessClaims, Claims, Register, RegisteredClaims } from './register.ts'
export type { StandardSchemaV1 } from './standard-schema.ts'
export type {
  Action,
  ActionHelpers,
  AfterEntry,
  AnyMachineDef,
  AskCanReachFirst,
  BrowserEventOf,
  Capabilities,
  CollectionKeys,
  CollectionPeer,
  CollectionSource,
  Effect,
  EffectInvocation,
  EffectMeta,
  EffectSession,
  EmitDeclaration,
  EmitNameOf,
  EmitsConfig,
  EntryEffect,
  EventDef,
  EventInputOf,
  EventObject,
  EventOf,
  FactOf,
  Guard,
  GuardHelpers,
  InstanceOf,
  KeyOf,
  Lifecycle,
  LoadContext,
  Loaded,
  MachineDef,
  NamedPeers,
  NoAccessRule,
  Peer,
  PeerHelpers,
  PeersMap,
  PeerWho,
  Reached,
  Refusal,
  RefusalIssue,
  RefusalOf,
  SelectorMap,
  Sender,
  SentBy,
  Snapshot,
  StateNameOf,
  StateNode,
  Transition,
  TransitionConfig,
} from './types.ts'
export { isStatorMachine } from './types.ts'
