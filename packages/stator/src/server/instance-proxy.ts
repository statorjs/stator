import {
  type AnyActor,
  type AnyMachineDef,
  collectionPeersOf,
  type MachineDef,
  type PeerHelpers,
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

const proxyToId = new WeakMap<object, string>()

/** The id of the instance behind a proxy: what its bindings, its patches and
 *  its events are filed under. */
export function idForProxy(proxy: object): string | undefined {
  return proxyToId.get(proxy)
}

export function createInstanceProxy<TDef extends MachineDef>(
  def: TDef,
  actor: AnyActor,
  /** Resolve a sibling machine's proxy for reads-aware selectors. Lazy —
   *  called at selector-access time, so graph load order doesn't matter.
   *  Omitted (tests, contexts without a graph): reads access throws. */
  resolveRead?: (name: string) => unknown,
  /** The instance's id: the machine's name, with the key after it for one
   *  instance of a machine that has a key. */
  id: string = def.name,
): InstanceHandle<TDef> {
  const proxy = Object.create(null) as Record<string, unknown>

  // Selectors receive the same helpers shape actions/guards get. The peer
  // views are the sibling proxies themselves, so a peer machine's own
  // peer-aware selectors recurse naturally. (A cycle between selectors is an
  // author error and shows up as a stack overflow.)
  const collections = collectionPeersOf(def)
  const peers = new Proxy({} as Record<string, unknown>, {
    get(_t, prop: string) {
      if (Object.hasOwn(collections, prop)) return collections[prop]
      const sibling = resolveRead?.(prop)
      // One instance named by a key may name nothing, and reads as absent.
      if (sibling === undefined && def.keyedPeers.some((peer) => peer.name === prop)) {
        return undefined
      }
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
  const helpers: PeerHelpers = { peers }

  // A live connection keeps its render closures for as long as it is open,
  // and a fan-out pass replaces a touched machine's actor and proxy. A
  // template that wrote `value={cart.total}` in an arm still holds the proxy
  // it was first rendered with, so a property read during such a pass is
  // answered by the proxy the pass is running against, as a `read()` is.
  const current = (): Record<string, unknown> | undefined => {
    const live = getCurrentRenderState()?.currentRuntime?.proxyFor(id)
    return live && live !== proxy ? (live as Record<string, unknown>) : undefined
  }

  for (const [name, selector] of Object.entries(def.selectors)) {
    Object.defineProperty(proxy, name, {
      enumerable: true,
      configurable: false,
      get: () => {
        const live = current()
        return live ? live[name] : selector(actor.getSnapshot().context, helpers)
      },
    })
  }

  Object.defineProperty(proxy, 'send', {
    enumerable: false,
    configurable: false,
    value: (event: { type: string; [k: string]: unknown }): EventDescriptor => {
      if (getCurrentRenderState()) {
        return createEventDescriptor(id, event)
      }
      throw new Error(
        `stator: ${def.name}.send() was called outside a render. In a template it describes ` +
          'an event for the page to send, and it does nothing else. Server code sends through ' +
          'the dispatch path, which saves the result and tells the pages that show it: ' +
          'dispatch() in a command route, dispatch() for a shared machine, and a flow ' +
          'between machines.',
      )
    },
  })

  Object.defineProperty(proxy, 'submit', {
    enumerable: false,
    configurable: false,
    value: (
      type: string,
      fixed?: Record<string, unknown>,
      opts?: { reset?: boolean },
    ): EventDescriptor => {
      if (!getCurrentRenderState()) {
        throw new Error(
          `stator: ${def.name}.submit('${type}') was called outside a render. ` +
            `It describes a form for a template's on:submit. Server code sends with send().`,
        )
      }
      // The fields come from the visitor, so something has to check them, and
      // only an event declared with a schema has anything that does.
      const declared = Object.hasOwn(def.events, type) ? def.events[type] : undefined
      if (!declared) {
        throw new Error(
          `stator: ${def.name}.submit('${type}'): ${def.name} declares no event '${type}'.`,
        )
      }
      if (declared.trust === 'server') {
        throw new Error(
          `stator: ${def.name}.submit('${type}'): '${type}' is serverOnly, and a form is sent by the browser.`,
        )
      }
      return createEventDescriptor(id, { ...fixed, type }, true, opts)
    },
  })

  Object.defineProperty(proxy, 'state', {
    enumerable: true,
    configurable: false,
    // Engine state value is a path array (`['idle']`); expose the leaf name as
    // a string so templates/selectors see the current state key as before.
    get: () => {
      const live = current()
      if (live) return live.state
      const v = actor.getSnapshot().value
      return v[v.length - 1]
    },
  })

  Object.defineProperty(proxy, 'snapshot', {
    enumerable: true,
    configurable: false,
    get: () => current()?.snapshot ?? actor.getSnapshot(),
  })

  proxyToDef.set(proxy, def)
  proxyToId.set(proxy, id)

  return {
    def,
    actor,
    proxy: proxy as unknown as InstanceOf<TDef>,
  }
}
