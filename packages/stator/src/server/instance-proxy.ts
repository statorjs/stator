import {
  type ActionHelpers,
  type AnyActor,
  type AnyMachineDef,
  collectionPeersOf,
  type MachineDef,
} from '../engine/index.ts'
import type { InstanceOf } from '../template/types.ts'
import {
  createEventDescriptor,
  type EventDescriptor,
  getCurrentRenderState,
} from './render-context.ts'

export interface InstanceHandle<TDef extends MachineDef = MachineDef> {
  readonly def: TDef
  readonly actor: AnyActor
  readonly proxy: InstanceOf<TDef>
}

const proxyToDef = new WeakMap<object, AnyMachineDef>()

export function defForProxy(proxy: object): AnyMachineDef | undefined {
  return proxyToDef.get(proxy)
}

export function createInstanceProxy<TDef extends MachineDef>(
  def: TDef,
  actor: AnyActor,
  /** Resolve a sibling machine's proxy for reads-aware selectors. Lazy —
   *  called at selector-access time, so graph load order doesn't matter.
   *  Omitted (tests, contexts without a graph): reads access throws. */
  resolveRead?: (name: string) => unknown,
): InstanceHandle<TDef> {
  const proxy = Object.create(null) as Record<string, unknown>

  // Selectors receive the same helpers shape actions/guards get. The peer
  // views are the sibling proxies themselves, so a peer machine's own
  // peer-aware selectors recurse naturally. (A cycle between selectors is an
  // author error and shows up as a stack overflow.) One proxy serves both
  // `peers` and its old name `reads`.
  const collections = collectionPeersOf(def)
  const peers = new Proxy({} as Record<string, unknown>, {
    get(_t, prop: string) {
      if (Object.hasOwn(collections, prop)) return collections[prop]
      const sibling = resolveRead?.(prop)
      if (sibling === undefined) {
        throw new Error(
          `stator: selector on "${def.name}" accessed peers.${prop}, but "${prop}" ` +
            `is not resolvable here — declare it in peers: and evaluate selectors ` +
            `through a runtime/store-backed instance.`,
        )
      }
      return sibling
    },
  })
  const helpers: ActionHelpers = { peers, reads: peers }

  for (const [name, selector] of Object.entries(def.selectors)) {
    Object.defineProperty(proxy, name, {
      enumerable: true,
      configurable: false,
      get: () => selector(actor.getSnapshot().context, helpers),
    })
  }

  Object.defineProperty(proxy, 'send', {
    enumerable: false,
    configurable: false,
    value: (event: { type: string; [k: string]: unknown }): EventDescriptor | undefined => {
      if (getCurrentRenderState()) {
        return createEventDescriptor(def.name, event)
      }
      actor.send(event as never)
      return undefined
    },
  })

  Object.defineProperty(proxy, 'submit', {
    enumerable: false,
    configurable: false,
    value: (
      type: string,
      fixed?: Record<string, unknown>,
      options?: { reset?: boolean; to?: string },
    ): EventDescriptor => {
      if (!getCurrentRenderState()) {
        throw new Error(
          `stator: ${def.name}.submit('${type}') was called outside a render. ` +
            `It describes a form for a template's on:submit. Server code sends with send().`,
        )
      }
      // The fields come from the visitor, so something has to check them, and
      // only an event declared with a schema has anything that does.
      const declared = def.events?.[type]
      if (!declared) {
        throw new Error(
          def.events
            ? `stator: ${def.name}.submit('${type}'): ${def.name} declares no event '${type}'.`
            : `stator: ${def.name}.submit('${type}'): ${def.name} declares its events as a type only, ` +
                `so nothing would check what the visitor typed. Declare them with events({ ${type}: <schema> }).`,
        )
      }
      if (declared.trust === 'server') {
        throw new Error(
          `stator: ${def.name}.submit('${type}'): '${type}' is serverOnly, and a form is sent by the browser.`,
        )
      }
      const to = options?.to
      // The page goes there with no further check, so it must be a path on
      // this site and nothing a visitor's data could turn into another host.
      if (to !== undefined && (!to.startsWith('/') || to.startsWith('//') || to.includes('\\'))) {
        throw new Error(
          `stator: ${def.name}.submit('${type}'): \`to\` must be a path on this site that starts with one "/". Got ${JSON.stringify(to)}.`,
        )
      }
      return createEventDescriptor(
        def.name,
        { ...fixed, type },
        { reset: options?.reset !== false, ...(to !== undefined ? { to } : {}) },
      )
    },
  })

  Object.defineProperty(proxy, 'state', {
    enumerable: true,
    configurable: false,
    // Engine state value is a path array (`['idle']`); expose the leaf name as
    // a string so templates/selectors see the current state key as before.
    get: () => {
      const v = actor.getSnapshot().value
      return v[v.length - 1]
    },
  })

  Object.defineProperty(proxy, 'snapshot', {
    enumerable: true,
    configurable: false,
    get: () => actor.getSnapshot(),
  })

  proxyToDef.set(proxy, def)

  return {
    def,
    actor,
    proxy: proxy as unknown as InstanceOf<TDef>,
  }
}
