import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { extname, relative, resolve } from 'node:path'
import ts from 'typescript'
import { property, text } from './flow-loops.ts'
import { routeOfferedEvents } from './offered-events.ts'

/**
 * Pages that send an event whose outcome arrives later, and are not live.
 *
 * An event's answer says only whether the machine took it. When the
 * transition it takes enters a state with an entry effect, what that effect
 * finds out is a later commit, and it reaches a page over the page's live
 * connection. A page without one shows the waiting state until it is loaded
 * again. So a page that can send such an event must be `// @stator live`.
 *
 * This reads what is written plainly: a machine whose `states` and `on` are
 * object literals in its own file, a transition's `to` as a literal, and the
 * events a page sends as `routeOfferedEvents` reads them. A page whose sends
 * cannot all be read is not covered, and neither is a wait a flow leads to.
 */
export async function liveOutcomeErrors(
  root: string,
  routes: readonly string[],
  machinesDir: string = resolve(root, 'machines'),
): Promise<string[]> {
  const waiting = await waitingEvents(machinesDir)
  if (waiting.size === 0) return []
  const errors: string[] = []
  for (const route of [...routes].sort()) {
    const source = await readFile(route, 'utf8')
    if (isLive(route, source)) continue
    const offered = await routeOfferedEvents(route, root)
    for (const [machine, events] of waiting) {
      if (offered.machines && !offered.machines.has(machine)) continue
      const sent = [...events].filter(([event]) => offered.types.has(event))
      if (sent.length === 0) continue
      const names = sent.map(([event]) => event)
      const list =
        names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
      const states = [...new Set(sent.map(([, wait]) => `"${wait.state}"`))].join(' and ')
      errors.push(
        `${relative(root, route)}: this page can send ${list} to "${machine}", and the page ` +
          'is not live.\n' +
          `  ${names.length === 1 ? 'It takes' : 'They take'} ${machine} to ${states}, whose ` +
          'entry effect finds out what becomes of it. That arrives later, over the live ' +
          'connection, so this page would go on showing the wait until it is loaded again.\n' +
          '  Mark the page `// @stator live`.',
      )
    }
  }
  return errors
}

/** A route that holds a live connection. */
function isLive(file: string, source: string): boolean {
  if (file.endsWith('.stator')) {
    const fence = /^---\r?\n([\s\S]*?)\r?\n---/.exec(source)?.[1] ?? ''
    return /^\s*\/\/\s*@stator\s+live\b/m.test(fence)
  }
  return /\blive\s*:\s*true\b/.test(source)
}

/** For each machine, the events a transition takes into a state that waits
 *  on its entry effect, and which state that is. */
async function waitingEvents(
  machinesDir: string,
): Promise<Map<string, Map<string, { state: string }>>> {
  const out = new Map<string, Map<string, { state: string }>>()
  if (!existsSync(machinesDir)) return out
  const entries = await readdir(machinesDir, { withFileTypes: true, recursive: true })
  for (const entry of entries) {
    const ext = extname(entry.name)
    if (!entry.isFile() || (ext !== '.ts' && ext !== '.js')) continue
    const file = resolve(entry.parentPath, entry.name)
    const found = waitsIn(file, await readFile(file, 'utf8'))
    if (found && found.events.size > 0) out.set(found.name, found.events)
  }
  return out
}

function waitsIn(
  file: string,
  code: string,
): { name: string; events: Map<string, { state: string }> } | undefined {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true)
  let config: ts.ObjectLiteralExpression | undefined
  const visit = (node: ts.Node): void => {
    if (
      !config &&
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'defineMachine' &&
      node.arguments[0] &&
      ts.isObjectLiteralExpression(node.arguments[0])
    ) {
      config = node.arguments[0]
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (!config) return undefined
  const name = text(property(config, 'name'))
  const states = property(config, 'states')
  if (name === undefined || !states || !ts.isObjectLiteralExpression(states)) return undefined

  // The states that wait: each has an entry effect.
  const waits = new Set<string>()
  const ons: ts.Expression[] = []
  const top = property(config, 'on')
  if (top) ons.push(top)
  for (const member of states.properties) {
    if (!ts.isPropertyAssignment(member) || !ts.isObjectLiteralExpression(member.initializer)) {
      continue
    }
    const stateName = ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)
    if (!stateName) continue
    if (property(member.initializer, 'entry')) waits.add(member.name.text)
    const on = property(member.initializer, 'on')
    if (on) ons.push(on)
  }

  const events = new Map<string, { state: string }>()
  for (const on of ons) {
    if (!ts.isObjectLiteralExpression(on)) continue
    for (const member of on.properties) {
      if (!ts.isPropertyAssignment(member)) continue
      if (!(ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))) continue
      const choices = ts.isArrayLiteralExpression(member.initializer)
        ? member.initializer.elements
        : [member.initializer]
      for (const choice of choices) {
        if (!ts.isObjectLiteralExpression(choice)) continue
        const to = text(property(choice, 'to'))
        if (to !== undefined && waits.has(to)) events.set(member.name.text, { state: to })
      }
    }
  }
  return { name, events }
}
