import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { basename, dirname, extname, relative, resolve } from 'node:path'
import ts from 'typescript'

/**
 * Flows that would set one another off without end, found by reading the
 * source. A flow sends an event to a machine, the machine may announce
 * something when it takes that event, and a flow may hear that. Where the
 * chain comes back to the flow it started from, with nothing on the way that
 * decides whether to go on, it is a loop.
 *
 * This reads what is written plainly and no more: a `to(Machine, { type })`
 * with a literal type inside a flow's `send`, and an `emit` beside a
 * transition under a machine's `on`. A target worked out some other way is
 * not seen, so a loop through it is not found. A chain with a `when` on one
 * of its flows, or a `when` on one of its transitions, is left alone: that is
 * where a chain meant to come round is told when to stop. At runtime a chain
 * is stopped by its depth whatever this found.
 */
export async function flowLoopErrors(
  root: string,
  flowsDir: string = resolve(root, 'flows'),
): Promise<string[]> {
  const flows = await readFlows(flowsDir)
  if (flows.length === 0) return []

  const machines = new Map<string, Announces>()
  const announces = async (file: string): Promise<Announces> => {
    let known = machines.get(file)
    if (!known) {
      known = existsSync(file) ? announcedBy(file, await readFile(file, 'utf8')) : new Map()
      machines.set(file, known)
    }
    return known
  }

  // One flow leads to another when what it sends may make the machine
  // announce what the other hears.
  const edges = new Map<Flow, Edge[]>()
  for (const flow of flows) {
    const out: Edge[] = []
    for (const sent of flow.sends) {
      for (const [emit, always] of (await announces(sent.machine)).get(sent.event) ?? []) {
        for (const next of flows) {
          if (next.from !== sent.machine || !next.events.includes(emit)) continue
          out.push({ to: next, sent, emit, decided: flow.guarded || !always })
        }
      }
    }
    edges.set(flow, out)
  }

  const errors: string[] = []
  const reported = new Set<string>()
  const walk = (start: Flow, at: Flow, path: Edge[], seen: Set<Flow>): void => {
    for (const edge of edges.get(at) ?? []) {
      if (edge.decided) continue
      if (edge.to === start) {
        const loop = [...path, edge]
        const id = [...new Set(loop.map((e) => e.to.name))].sort().join('|')
        if (reported.has(id)) continue
        reported.add(id)
        errors.push(describe(root, start, loop))
      } else if (!seen.has(edge.to)) {
        walk(start, edge.to, [...path, edge], new Set([...seen, edge.to]))
      }
    }
  }
  for (const flow of flows) walk(flow, flow, [], new Set([flow]))
  return errors
}

/** Every flow the files of a directory export, as far as the source says. */
export async function readFlows(flowsDir: string): Promise<Flow[]> {
  if (!existsSync(flowsDir)) return []
  const flows: Flow[] = []
  for (const entry of await readdir(flowsDir, { withFileTypes: true })) {
    const ext = extname(entry.name)
    if (!entry.isFile() || (ext !== '.ts' && ext !== '.js')) continue
    const file = resolve(flowsDir, entry.name)
    flows.push(...flowsIn(file, await readFile(file, 'utf8')))
  }
  return flows
}

export interface Sent {
  /** The file of the machine the event is sent to. */
  machine: string
  event: string
  line: number
}

export interface Flow {
  name: string
  file: string
  line: number
  /** The file of the machine it hears. */
  from: string
  events: string[]
  sends: Sent[]
  guarded: boolean
}

interface Edge {
  to: Flow
  sent: Sent
  emit: string
  /** Something on the way decides whether the chain goes on. */
  decided: boolean
}

/** For each event a machine takes: what it may announce, and whether some
 *  transition announces it with no `when` to decide. */
type Announces = Map<string, Map<string, boolean>>

function describe(root: string, start: Flow, loop: Edge[]): string {
  const steps = [`  ${start.name}`]
  for (const edge of loop) {
    const machine = basename(edge.sent.machine, extname(edge.sent.machine))
    steps.push(`    sends ${edge.sent.event} to ${machine}, which announces ${edge.emit}`)
    steps.push(`  ${edge.to.name}`)
  }
  return (
    `${relative(root, start.file)}:${start.line}: these flows set one another off without end.\n` +
    `${steps.join('\n')}\n` +
    '  Nothing on the way decides whether to go on. Give one of the flows a `when` that says ' +
    'when the chain stops, or one of the transitions a `when`.'
  )
}

export const text = (node: ts.Node | undefined): string | undefined =>
  node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : undefined

export const property = (
  object: ts.ObjectLiteralExpression,
  name: string,
): ts.Expression | undefined => {
  for (const member of object.properties) {
    if (
      ts.isPropertyAssignment(member) &&
      (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) &&
      member.name.text === name
    ) {
      return member.initializer
    }
    if (
      ts.isMethodDeclaration(member) &&
      ts.isIdentifier(member.name) &&
      member.name.text === name
    ) {
      return member as unknown as ts.Expression
    }
  }
  return undefined
}

const strings = (node: ts.Expression | undefined): string[] => {
  if (!node) return []
  const one = text(node)
  if (one !== undefined) return [one]
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap((el) => text(el) ?? [])
  return []
}

/** The machine file each default import of a module names. */
function machineImports(source: ts.SourceFile, file: string): Map<string, string> {
  const imports = new Map<string, string>()
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue
    const from = text(statement.moduleSpecifier)
    const local = statement.importClause?.name?.text
    if (!from || !local || !from.startsWith('.')) continue
    imports.set(local, resolve(dirname(file), from))
  }
  return imports
}

/** Every flow a file exports, with what its `send` plainly sends. */
function flowsIn(file: string, code: string): Flow[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true)
  const imports = machineImports(source, file)
  const flows: Flow[] = []
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      const call = declaration.initializer
      if (
        !call ||
        !ts.isCallExpression(call) ||
        !ts.isIdentifier(call.expression) ||
        call.expression.text !== 'defineFlow' ||
        !ts.isIdentifier(declaration.name)
      ) {
        continue
      }
      const config = call.arguments[0]
      if (!config || !ts.isObjectLiteralExpression(config)) continue
      const from = property(config, 'from')
      const fromFile = from && ts.isIdentifier(from) ? imports.get(from.text) : undefined
      if (!fromFile) continue
      const sends: Sent[] = []
      const send = property(config, 'send')
      const visit = (node: ts.Node): void => {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'to'
        ) {
          const [target, event] = node.arguments
          // `Machine`, or `Machine.at(key)`.
          const named =
            target && ts.isIdentifier(target)
              ? target
              : target &&
                  ts.isCallExpression(target) &&
                  ts.isPropertyAccessExpression(target.expression) &&
                  target.expression.name.text === 'at' &&
                  ts.isIdentifier(target.expression.expression)
                ? target.expression.expression
                : undefined
          const machine = named ? imports.get(named.text) : undefined
          const type =
            event && ts.isObjectLiteralExpression(event) ? text(property(event, 'type')) : undefined
          if (machine && type !== undefined) {
            const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1
            sends.push({ machine, event: type, line })
          }
        }
        ts.forEachChild(node, visit)
      }
      if (send) visit(send)
      flows.push({
        name: `${basename(file, extname(file))}.${declaration.name.text}`,
        file,
        line: source.getLineAndCharacterOfPosition(declaration.getStart()).line + 1,
        from: fromFile,
        events: strings(property(config, 'event')),
        sends,
        guarded: property(config, 'when') !== undefined,
      })
    }
  }
  return flows
}

/** What a machine may announce for each event it takes, read from every
 *  `on` in its file whatever state it is under. */
function announcedBy(file: string, code: string): Announces {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true)
  const announces: Announces = new Map()
  const note = (event: string, transition: ts.Expression): void => {
    if (!ts.isObjectLiteralExpression(transition)) return
    const always =
      property(transition, 'when') === undefined && property(transition, 'guard') === undefined
    for (const emit of strings(property(transition, 'emit'))) {
      const known = announces.get(event) ?? new Map<string, boolean>()
      known.set(emit, (known.get(emit) ?? false) || always)
      announces.set(event, known)
    }
  }
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'on' &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      for (const member of node.initializer.properties) {
        if (!ts.isPropertyAssignment(member)) continue
        const event =
          ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)
            ? member.name.text
            : undefined
        if (event === undefined) continue
        if (ts.isArrayLiteralExpression(member.initializer)) {
          for (const transition of member.initializer.elements) note(event, transition)
        } else {
          note(event, member.initializer)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return announces
}
