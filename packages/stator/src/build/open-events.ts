import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { extname, relative, resolve } from 'node:path'
import ts from 'typescript'
import { property, readFlows, text } from './flow-loops.ts'

/**
 * Events the app's own machinery sends that a browser may send as well, found
 * by reading the source. First, those a flow sends. A shared machine with an `access` rule takes any event not marked
 * `serverOnly` from a browser the rule lets in. When a flow sends such an
 * event, the machine that announced the fact was meant to decide whether it
 * happens, and a browser can send the event without asking it.
 *
 * A session machine is left alone here. A flow that sends to one sends to
 * the session its fact was about, so the event is that session's either
 * way. What a session's browser must not send is an effect's completion,
 * and that is the mark on the event to say, which this check does not read.
 *
 * This reads what is written plainly: a `to(Machine, { type })` with a
 * literal type, and a machine whose `events` is an `events({ … })` map in
 * its own file. What it cannot read it says nothing about.
 */
export async function flowOpenEventErrors(
  root: string,
  flowsDir: string = resolve(root, 'flows'),
): Promise<string[]> {
  const machines = new Map<string, Machine | undefined>()
  const machineAt = async (file: string): Promise<Machine | undefined> => {
    if (!machines.has(file)) {
      machines.set(
        file,
        existsSync(file) ? machineIn(file, await readFile(file, 'utf8')) : undefined,
      )
    }
    return machines.get(file)
  }
  const errors: string[] = []
  for (const flow of await readFlows(flowsDir)) {
    for (const sent of flow.sends) {
      const machine = await machineAt(sent.machine)
      if (!machine?.open || machine.events.get(sent.event) !== 'open') continue
      errors.push(
        `${relative(root, flow.file)}:${sent.line}: flow "${flow.name}" sends ${sent.event} to ` +
          `"${machine.name}", and a browser may send it too.\n` +
          `  ${relative(root, sent.machine)} is a shared machine with an access rule, so a ` +
          'browser the rule lets in can send any event not marked serverOnly, whatever the ' +
          'machine that announced this fact would have allowed.\n' +
          `  Declare ${sent.event} with serverOnly<T>(), or serverOnly(schema) to keep its ` +
          'schema. If a browser is meant to send it as well, give the flow an event of its own.',
      )
    }
  }
  return errors
}

/**
 * Events a machine's own timer sends that a browser may send as well: an
 * `after` on a shared machine with an `access` rule, whose event is not
 * marked `serverOnly`. A browser the rule lets in could send the event
 * whenever it liked, as though the time had passed.
 */
export async function timerOpenEventErrors(
  root: string,
  machinesDir: string = resolve(root, 'machines'),
): Promise<string[]> {
  if (!existsSync(machinesDir)) return []
  const errors: string[] = []
  const entries = await readdir(machinesDir, { withFileTypes: true, recursive: true })
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const ext = extname(entry.name)
    if (!entry.isFile() || (ext !== '.ts' && ext !== '.js')) continue
    const file = resolve(entry.parentPath, entry.name)
    const machine = machineIn(file, await readFile(file, 'utf8'))
    if (!machine?.open) continue
    for (const timer of machine.timers) {
      if (machine.events.get(timer.event) !== 'open') continue
      errors.push(
        `${relative(root, file)}:${timer.line}: a timer of "${machine.name}" sends ` +
          `${timer.event}, and a browser may send it too.\n` +
          `  "${machine.name}" is a shared machine with an access rule, so a browser the rule ` +
          'lets in can send any event not marked serverOnly, as though the time had passed.\n' +
          `  Declare ${timer.event} with serverOnly<T>(), or serverOnly(schema) to keep its ` +
          'schema. If a person is meant to cause the same thing, give them an event of their own.',
      )
    }
  }
  return errors
}

interface Machine {
  name: string
  /** A shared machine a browser reaches. */
  open: boolean
  /** Each event the machine declares, and whether a browser may send it. */
  events: Map<string, 'open' | 'serverOnly'>
  /** Each event an `after` timer sends, where the timer is written. */
  timers: Array<{ event: string; line: number }>
}

function machineIn(file: string, code: string): Machine | undefined {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true)
  const calls = (name: string, node: ts.Node | undefined): ts.CallExpression | undefined =>
    node &&
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === name
      ? node
      : undefined

  // `const Events = events({ … })`, named by the machine below it.
  const maps = new Map<string, ts.Expression>()
  let config: ts.ObjectLiteralExpression | undefined
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (calls('events', node.initializer)) maps.set(node.name.text, node.initializer)
    }
    const defined = calls('defineMachine', node)?.arguments[0]
    if (!config && defined && ts.isObjectLiteralExpression(defined)) config = defined
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (!config) return undefined

  // `after: [{ delay, send: { type } }]`, under any state.
  const timers: Machine['timers'] = []
  const timed = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'after' &&
      ts.isArrayLiteralExpression(node.initializer)
    ) {
      for (const timer of node.initializer.elements) {
        if (!ts.isObjectLiteralExpression(timer)) continue
        const send = property(timer, 'send')
        const event =
          send && ts.isObjectLiteralExpression(send) ? text(property(send, 'type')) : undefined
        if (event === undefined) continue
        timers.push({
          event,
          line: source.getLineAndCharacterOfPosition(timer.getStart()).line + 1,
        })
      }
    }
    ts.forEachChild(node, timed)
  }
  timed(config)

  const declared = property(config, 'events')
  const map = declared && ts.isIdentifier(declared) ? maps.get(declared.text) : declared
  const entries = calls('events', map)?.arguments[0]
  const events = new Map<string, 'open' | 'serverOnly'>()
  if (entries && ts.isObjectLiteralExpression(entries)) {
    for (const member of entries.properties) {
      if (!ts.isPropertyAssignment(member)) continue
      const name =
        ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)
          ? member.name.text
          : undefined
      if (name === undefined) continue
      events.set(name, calls('serverOnly', member.initializer) ? 'serverOnly' : 'open')
    }
  }
  return {
    name: text(property(config, 'name')) ?? file,
    open:
      text(property(config, 'lifecycle')) === 'shared' && property(config, 'access') !== undefined,
    events,
    timers,
  }
}
