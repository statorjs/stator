import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { syncTypes } from '../../build/index.ts'
import { walkFiles } from '../../build/islands.ts'
import { contractErrors, reachIslands } from '../../build/library-islands.ts'
import { islandMachineErrors } from '../../build/machines.ts'
import { routeOfferedEvents } from '../../build/offered-events.ts'
import { sourceId } from '../../build/source-id.ts'
import type { VirtualSource } from '../../build/sync.ts'
import {
  CompileError,
  compile,
  compileWarnings,
  locAt,
  regionResolverFor,
} from '../../compiler/index.ts'
import { decodeMappings, type SourceMapV3 } from '../../compiler/source-map.ts'
import { loadConfig } from '../config.ts'
import type { CliContext } from '../run.ts'

export interface CheckOptions {
  /** Directory whose `.stator` files are checked, relative to the root. */
  dir?: string
  /** Routes the contract check walks from, relative to the root. */
  routesDir?: string
  /** The app's `events.schemas`. Under `'require'` a machine that declares
   *  its events as a type only is an error here, so the app fails in CI and
   *  not when it starts. */
  eventSchemas?: 'off' | 'warn' | 'require'
}

/**
 * Validate the WHOLE stack — server machines/routes/lib plus the generated
 * `.stator` types — with no output. `stator build` and `stator build:lib` run
 * it first, so a broken server import or island script fails the build
 * instead of shipping.
 *
 * Five steps: (1) `syncTypes` regenerates each `.stator.d.ts` + the virtual TSX
 * the language server typechecks for every `.stator` under `opts.dir` (default
 * the root), written under `<root>/.stator` either way; (2) every one of those
 * files goes through the real compiler — the same call `dev` makes on import
 * and the editor makes per edit, so all three reject the same inputs; (3)
 * every island script's use of a machine module is one the island bundler can
 * place, read by the analysis the bundler itself runs (`build/machines.ts`);
 * (4) every compiled component the routes reach in a package carries this
 * compiler's contract stamp (`library-islands.ts`), walking from
 * `opts.routesDir` (default `<dir>/routes`), skipped with a note when that
 * directory doesn't exist; (5) a `tsc --noEmit`-equivalent pass via the
 * TypeScript API over the nearest `tsconfig.json`, which also reports every
 * use of `@deprecated` Stator API in the app (`deprecatedUses`).
 * Compiler and deprecation warnings print but don't fail the check.
 */
export async function checkStack(root: string, opts: CheckOptions = {}): Promise<void> {
  const dir = opts.dir ? resolve(root, opts.dir) : root
  const { written, files, virtual } = await syncTypes(root, { dir })

  const { errors: compileErrors, warnings, clients } = await compileAll(root, files)
  const origins = new Map<string, Origin>()
  for (const [path, v] of virtual) origins.set(path, virtualOrigin(v))
  for (const c of clients) {
    const target = join(root, '.stator', 'check', `${relative(root, c.file)}.client.check.tsx`)
    await writeFile(target, c.code)
    origins.set(target.replace(/\\/g, '/'), clientOrigin(c))
  }
  warnings.push(...(await openRouteWarnings(root, files, opts.routesDir ?? join(dir, 'routes'))))
  if (warnings.length > 0) {
    process.stderr.write(`${warnings.join('\n\n')}\n\n`)
  }
  if (compileErrors.length > 0) {
    process.stderr.write(`${compileErrors.join('\n\n')}\n\n`)
  }

  const machineErrors = await islandMachineErrors(root, files, join(root, 'machines'))
  if (machineErrors.length > 0) process.stderr.write(`${machineErrors.join('\n\n')}\n\n`)

  const routesDir = opts.routesDir ? resolve(root, opts.routesDir) : join(dir, 'routes')
  let stampErrors: string[] = []
  if (existsSync(routesDir)) {
    const reach = await reachIslands({ routesDir, baseDir: root, shells: new Map() })
    stampErrors = await contractErrors(reach.packageComponents.values())
    if (stampErrors.length > 0) process.stderr.write(`${stampErrors.join('\n\n')}\n\n`)
  } else {
    process.stdout.write(`  note: no ${relPath(root, routesDir)}/ — contract check skipped\n`)
  }

  const configPath = ts.findConfigFile(root, ts.sys.fileExists, 'tsconfig.json')
  if (!configPath) throw new Error(`no tsconfig.json found at or above ${root}`)

  const parsed = ts.getParsedCommandLineOfConfigFile(
    configPath,
    { noEmit: true },
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (d) => {
        throw new Error(ts.flattenDiagnosticMessageText(d.messageText, ts.sys.newLine))
      },
    },
  )
  if (!parsed) throw new Error(`could not parse ${configPath}`)

  // Under `events.schemas: 'require'` the machines are read from the program's
  // types, so each machine file is in it whether or not the tsconfig lists it.
  const machineFiles = opts.eventSchemas === 'require' ? machineFilesIn(join(root, 'machines')) : []
  const program = ts.createProgram({
    rootNames: [...new Set([...parsed.fileNames, ...machineFiles])],
    options: parsed.options,
  })
  const schemaErrors = typeOnlyMachines(program, root, machineFiles)
  if (schemaErrors.length > 0) process.stderr.write(`${schemaErrors.join('\n\n')}\n\n`)
  const deprecations = deprecatedUses(program, root, origins)
  if (deprecations.length > 0) process.stderr.write(`${deprecations.join('\n\n')}\n\n`)
  warnings.push(...deprecations)
  const missed = sourcesReadsMiss(program, root, origins)
  if (missed.length > 0) process.stderr.write(`${missed.join('\n\n')}\n\n`)
  warnings.push(...missed)
  const plainErrors = plainMachineValues(program, root, origins)
  if (plainErrors.length > 0) process.stderr.write(`${plainErrors.join('\n\n')}\n\n`)
  // A generated check file is never emitted, so a `declaration: true`
  // tsconfig's declaration diagnostics don't apply to it.
  const undeclared = new Set<ts.Diagnostic>()
  for (const sf of program.getSourceFiles()) {
    if (!origins.has(sf.fileName.replace(/\\/g, '/'))) continue
    for (const d of program.getDeclarationDiagnostics(sf)) undeclared.add(d)
  }
  const diagnostics = dedupe(
    [...program.getConfigFileParsingDiagnostics(), ...ts.getPreEmitDiagnostics(program)]
      .filter((d) => !undeclared.has(d))
      .map((d) => toStatorSource(d, origins)),
  )

  if (diagnostics.length > 0) {
    process.stderr.write(
      ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCanonicalFileName: (f) => f,
        getCurrentDirectory: ts.sys.getCurrentDirectory,
        getNewLine: () => ts.sys.newLine,
      }),
    )
  }
  const n =
    compileErrors.length +
    machineErrors.length +
    stampErrors.length +
    schemaErrors.length +
    plainErrors.length +
    diagnostics.length
  if (n > 0) {
    throw new Error(`typecheck failed with ${n} error${n === 1 ? '' : 's'}`)
  }

  // Split the program into the app's own files vs. framework/lib overhead so the
  // count reads honestly: most of the program is @statorjs/stator's shipped source
  // (raw TS — typechecked, not `skipLibCheck`-skipped) plus TS libs, not your code.
  // App files = under the app root and outside node_modules; the rest is framework
  // + libs. The same split holds for an installed app (framework source lives under
  // `root/node_modules`, which the node_modules test excludes).
  const rootPrefix = `${root.replace(/\\/g, '/').replace(/\/+$/, '')}/`
  const sourceFiles = program.getSourceFiles()
  const appFiles = sourceFiles.filter(
    (sf) => sf.fileName.startsWith(rootPrefix) && !sf.fileName.includes('/node_modules/'),
  ).length
  const frameworkFiles = sourceFiles.length - appFiles

  const w = warnings.length
  const warned = w > 0 ? `, ${w} warning${w === 1 ? '' : 's'}` : ''
  process.stdout.write(
    `stator check: ok — ${written} .stator.d.ts, ${appFiles} app files (${frameworkFiles} framework files)${warned}\n`,
  )
}

/** The files discovery loads machines from: those directly under `machines/`. */
function machineFilesIn(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(ts|js|mts|mjs)$/.test(e.name) && !e.name.endsWith('.d.ts'))
    .map((e) => slashed(join(dir, e.name)))
    .sort()
}

/**
 * The machines that declare their events as a type only (`events: {} as
 * Events`), as located errors: what `events.schemas: 'require'` refuses.
 *
 * Read from the program's types and never by importing a machine: a union
 * made by `events()` carries a brand on every member, and a hand-written one
 * does not. A machine that passes no `events` at all has the bare event type
 * and is not reported here, since a type cannot say whether its chart handles
 * anything; `createApp` checks the loaded machine when the app starts.
 */
export function typeOnlyMachines(program: ts.Program, root: string, files: string[]): string[] {
  const checker = program.getTypeChecker()
  const out: string[] = []
  for (const file of files) {
    const sf = program.getSourceFile(file)
    const module = sf && checker.getSymbolAtLocation(sf)
    const exported = module && checker.tryGetMemberInModuleExports('default', module)
    if (!sf || !exported) continue
    const decl = exported.declarations?.[0]
    if (!decl) continue
    const type = checker.getTypeOfSymbolAtLocation(exported, decl)
    const event = checker.getPropertyOfType(type, '__event')
    if (!checker.getPropertyOfType(type, '__isStatorMachine') || !event) continue
    const union = checker.getTypeOfSymbolAtLocation(event, decl)
    if (union.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never)) continue
    const members = union.isUnion() ? union.types : [union]
    const branded = members.some((m) =>
      checker.getPropertiesOfType(m).some((p) => String(p.escapedName).startsWith('__@CHECKED@')),
    )
    if (branded) continue
    // The bare event type, `{ type: string }`: no `events` was passed.
    const literal = members.some((m) => {
      const t = checker.getPropertyOfType(m, 'type')
      return t !== undefined && checker.getTypeOfSymbolAtLocation(t, decl).isStringLiteral()
    })
    if (!literal) continue
    const name = checker.getPropertyOfType(type, 'name')
    const nameType = name && checker.getTypeOfSymbolAtLocation(name, decl)
    const label = nameType?.isStringLiteral() ? `machine "${nameType.value}"` : 'this machine'
    const loc = locAt(sf.text, decl.getStart(sf))
    out.push(
      `${relPath(root, file)}:${loc.line}:${loc.column} - error: ${label} declares its events ` +
        'as a type only, and events.schemas is "require". Declare them with events({...}) ' +
        `from '@statorjs/stator/machine'.\n\n${loc.frame}`,
    )
  }
  return out
}

/** This package's own root, real path: what "declared by Stator" is measured
 *  against, beside any installed copy under `node_modules/@statorjs/stator`. */
const slashed = (p: string): string => p.replace(/\\/g, '/')
const STATOR_ROOT = `${slashed(realpathSync(fileURLToPath(new URL('../../..', import.meta.url))))}/`

const declaredByStator = (decl: ts.Declaration): boolean => {
  const f = decl.getSourceFile().fileName.replace(/\\/g, '/')
  return f.startsWith(`${STATOR_ROOT}src/`) || f.includes('/node_modules/@statorjs/stator/')
}

/** A `@deprecated` tag's text on one line. */
const adviceText = (tag: ts.JSDocDeprecatedTag): string =>
  (ts.getTextOfJSDocComment(tag.comment) ?? '').replace(/\s+/g, ' ').trim()

/**
 * Every use of `@deprecated` Stator API in the app's own files, as located
 * warnings. Read from the program's types, not a list of names: a use is
 * reported when the declaration it resolves to is in `@statorjs/stator` and
 * carries a `@deprecated` JSDoc tag, whose text is the advice. Covers a
 * reference (`Stator.reads`, `helpers.reads`, an imported type), a property
 * set in an object literal (`reads:` in a definer's config, which TypeScript's
 * own deprecation hints do not cover), a destructured property
 * (`({ reads }) => …`), and a call resolving to a deprecated overload
 * (`defineApiRoute({ method: 'GET' })`). A use in a generated check file is
 * reported at its `.stator` source, and only when it maps to one, so code the
 * compiler generates is never reported.
 */
export function deprecatedUses(
  program: ts.Program,
  root: string,
  origins: Map<string, Origin>,
): string[] {
  const checker = program.getTypeChecker()
  const rootPrefix = `${root.replace(/\\/g, '/').replace(/\/+$/, '')}/`
  const generatedDir = `${rootPrefix}.stator/`
  const out: string[] = []

  /** The advice of a symbol every declaration of which is a deprecated
   *  Stator declaration; undefined otherwise. */
  const adviceOf = (symbol: ts.Symbol | undefined): string | undefined => {
    if (!symbol) return undefined
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
    const decls = target.declarations ?? []
    if (decls.length === 0 || !decls.every(declaredByStator)) return undefined
    const tags = decls.map((d) => ts.getJSDocDeprecatedTag(d))
    if (tags.some((t) => !t)) return undefined
    return adviceText(tags[0]!)
  }
  const propertyAdvice = (type: ts.Type | undefined, name: string): string | undefined =>
    type ? adviceOf(checker.getPropertyOfType(checker.getApparentType(type), name)) : undefined

  for (const sf of program.getSourceFiles()) {
    const fileName = sf.fileName.replace(/\\/g, '/')
    if (!fileName.startsWith(rootPrefix) || fileName.includes('/node_modules/')) continue
    if (sf.isDeclarationFile) continue
    const origin = origins.get(fileName)
    if (!origin && fileName.startsWith(generatedDir)) continue
    const seen = new Set<number>()

    const report = (node: ts.Node, what: string, advice: string): void => {
      const start = node.getStart(sf)
      if (seen.has(start)) return
      seen.add(start)
      let text = sf.text
      let file = fileName
      let at = start
      if (origin) {
        const mapped = origin.locate(start, node.getWidth(sf), sf.text)
        if (!mapped) return
        text = origin.text
        file = origin.file
        at = mapped[0]
      }
      const loc = locAt(text, at)
      const message = `${what} is deprecated${advice ? `: ${advice}` : '.'}`
      out.push(
        `${relPath(root, file)}:${loc.line}:${loc.column} - warning: ${message}\n\n${loc.frame}`,
      )
    }

    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
        const decl = checker.getResolvedSignature(n)?.declaration
        if (decl && !ts.isJSDocSignature(decl) && declaredByStator(decl)) {
          const tag = ts.getJSDocDeprecatedTag(decl)
          const callee = ts.isPropertyAccessExpression(n.expression)
            ? n.expression.name
            : n.expression
          if (tag && adviceOf(checker.getSymbolAtLocation(callee)) === undefined) {
            report(callee, `this form of ${callee.getText(sf)}()`, adviceText(tag))
          }
        }
      }
      if (ts.isIdentifier(n)) {
        const parent = n.parent
        const declaresName =
          (ts.isPropertyAssignment(parent) ||
            ts.isShorthandPropertyAssignment(parent) ||
            ts.isBindingElement(parent)) &&
          parent.name === n
        if (!declaresName) {
          const advice = adviceOf(checker.getSymbolAtLocation(n))
          if (advice !== undefined) {
            const what =
              ts.isPropertyAccessExpression(parent) &&
              parent.name === n &&
              ts.isIdentifier(parent.expression)
                ? `${parent.expression.text}.${n.text}`
                : n.text
            report(n, `'${what}'`, advice)
          }
        }
      }
      if (
        (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) &&
        ts.isObjectLiteralExpression(n.parent) &&
        (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name))
      ) {
        const advice = propertyAdvice(checker.getContextualType(n.parent), n.name.text)
        if (advice !== undefined) report(n.name, `'${n.name.text}'`, advice)
      }
      if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent) && !n.dotDotDotToken) {
        const key = n.propertyName ?? n.name
        if (ts.isIdentifier(key)) {
          const advice = propertyAdvice(checker.getTypeAtLocation(n.parent), key.text)
          if (advice !== undefined) report(key, `'${key.text}'`, advice)
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  return out
}

/** A machine or a collection, by its type: the two things a selector can
 *  reach into that change after the page has rendered. */
function hiddenSourceKind(checker: ts.TypeChecker, type: ts.Type): 'machine' | 'collection' | null {
  const send = checker.getPropertyOfType(type, 'send')?.declarations?.[0]
  if (
    send &&
    declaredByStator(send) &&
    checker.getPropertyOfType(type, 'snapshot') &&
    !checker.getPropertyOfType(type, '__actor')
  ) {
    return 'machine'
  }
  const subscribe = checker.getPropertyOfType(type, 'subscribe')?.declarations?.[0]
  if (subscribe && declaredByStator(subscribe) && checker.getPropertyOfType(type, 'entry')) {
    return 'collection'
  }
  return null
}

/**
 * Every value a `.stator` template takes from a machine or a collection and
 * renders outside a `read()`, as located warnings: `{cart.total}`, a name the
 * frontmatter set from one (`const p = catalog.bySlug(slug)`, then `{p.name}`),
 * and a frontmatter function that reaches one. Such a value is rendered once,
 * so the page keeps it when the machine changes.
 *
 * A machine handed on whole is not a value taken from it, and neither is an
 * event a handler describes, which is read when it is sent.
 */
export function plainMachineValues(
  program: ts.Program,
  root: string,
  origins: Map<string, Origin>,
): string[] {
  const checker = program.getTypeChecker()
  const out: string[] = []
  for (const sf of program.getSourceFiles()) {
    const origin = origins.get(sf.fileName.replace(/\\/g, '/'))
    if (!origin) continue
    const page = sf.statements.find(
      (n): n is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(n) &&
        (n.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ?? false),
    )
    if (!page?.body) continue

    /** Names the frontmatter set from a machine, with the machine's name. */
    const taken = new Map<ts.Symbol, string>()
    const isRead = (n: ts.Node): boolean => {
      if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return false
      if (n.expression.text !== 'read' && n.expression.text !== 'once') return false
      const decl = checker.getResolvedSignature(n)?.declaration
      return decl !== undefined && !ts.isJSDocSignature(decl) && declaredByStator(decl)
    }
    /** The machine this one node takes a value from, if it does. */
    const direct = (n: ts.Node): string | undefined => {
      if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) {
        if (hiddenSourceKind(checker, checker.getTypeAtLocation(n.expression))) {
          const name = ts.isPropertyAccessExpression(n) ? n.name.text : ''
          if (name !== 'send' && name !== 'entry') return n.expression.getText(sf)
        }
        return undefined
      }
      if (ts.isIdentifier(n)) {
        const parent = n.parent
        const isName =
          (ts.isPropertyAccessExpression(parent) && parent.name === n) ||
          (ts.isPropertyAssignment(parent) && parent.name === n) ||
          (ts.isJsxAttribute(parent) && parent.name === n) ||
          ((ts.isParameter(parent) ||
            ts.isVariableDeclaration(parent) ||
            ts.isBindingElement(parent)) &&
            parent.name === n)
        if (isName) return undefined
        const symbol = ts.isShorthandPropertyAssignment(parent)
          ? checker.getShorthandAssignmentValueSymbol(parent)
          : checker.getSymbolAtLocation(n)
        return symbol ? taken.get(symbol) : undefined
      }
      return undefined
    }
    const anywhereIn = (node: ts.Node): string | undefined => {
      let hit: string | undefined
      const look = (n: ts.Node): void => {
        if (hit !== undefined || isRead(n)) return
        hit = direct(n)
        if (hit === undefined) ts.forEachChild(n, look)
      }
      look(node)
      return hit
    }
    const bind = (name: ts.BindingName, machine: string): void => {
      if (ts.isIdentifier(name)) {
        const symbol = checker.getSymbolAtLocation(name)
        if (symbol) taken.set(symbol, machine)
        return
      }
      for (const el of name.elements) if (ts.isBindingElement(el)) bind(el.name, machine)
    }

    let markup: ts.Expression | undefined
    for (const statement of page.body.statements) {
      if (ts.isReturnStatement(statement)) markup = statement.expression
      if (!ts.isVariableStatement(statement)) continue
      for (const decl of statement.declarationList.declarations) {
        const machine = decl.initializer && anywhereIn(decl.initializer)
        if (machine !== undefined) bind(decl.name, machine)
      }
    }
    if (!markup) continue

    const seen = new Set<string>()
    const scan = (n: ts.Node): void => {
      if (isRead(n)) return
      // An event handler describes an event. Its values are read when it runs.
      if (
        ts.isJsxAttribute(n) &&
        ts.isJsxNamespacedName(n.name) &&
        n.name.namespace.text === 'on'
      ) {
        return
      }
      const machine = direct(n)
      if (machine === undefined) {
        ts.forEachChild(n, scan)
        return
      }
      const mapped = origin.locate(n.getStart(sf), n.getWidth(sf), sf.text)
      if (!mapped) return
      const loc = locAt(origin.text, mapped[0])
      const text = n.getText(sf)
      const id = `${loc.line}:${text}`
      if (seen.has(id)) return
      seen.add(id)
      const from = text === machine || text.startsWith(`${machine}.`) ? '' : `, from '${machine}'`
      out.push(
        `${relPath(root, origin.file)}:${loc.line}:${loc.column} - error: '${text}' is a ` +
          `machine's value${from}, rendered once here, so the page keeps it when the machine ` +
          `changes. Render it through a read: read(${machine}, (m) => …), or read: on the ` +
          `element. Where once is what is meant, such as a field's starting value, say so: ` +
          `once(…), or once: on the element.\n\n${loc.frame}`,
      )
    }
    scan(markup)
  }
  return out
}

/**
 * Every `read()` whose selector reaches a machine or a collection the read was
 * not given, directly or through a function the app declares, as located
 * warnings. Such a read is run again only when its own sources change, so the
 * page keeps the other's old value.
 */
export function sourcesReadsMiss(
  program: ts.Program,
  root: string,
  origins: Map<string, Origin>,
): string[] {
  const checker = program.getTypeChecker()
  const out: string[] = []
  const appCode = (sf: ts.SourceFile): boolean =>
    !sf.isDeclarationFile && !sf.fileName.includes('/node_modules/')
  const resolve = (symbol: ts.Symbol): ts.Symbol =>
    symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
  /** The body of a function the app declares, for a name that is called. */
  const functionOf = (symbol: ts.Symbol): ts.FunctionLikeDeclaration | undefined => {
    const decl = resolve(symbol).declarations?.[0]
    if (!decl || !appCode(decl.getSourceFile()) || declaredByStator(decl)) return undefined
    if (ts.isFunctionDeclaration(decl)) return decl
    if (ts.isVariableDeclaration(decl) && decl.initializer) {
      const init = decl.initializer
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return init
    }
    return undefined
  }

  for (const sf of program.getSourceFiles()) {
    const origin = origins.get(sf.fileName.replace(/\\/g, '/'))
    if (!origin) continue
    const seen = new Set<string>()
    const visit = (n: ts.Node): void => {
      ts.forEachChild(n, visit)
      if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return
      if (n.expression.text !== 'read' || n.arguments.length < 2) return
      const decl = checker.getResolvedSignature(n)?.declaration
      if (!decl || ts.isJSDocSignature(decl) || !declaredByStator(decl)) return
      const selectorArg = n.arguments[1]!
      // A selector written in place, or the name of a function the app declares.
      const named = ts.isIdentifier(selectorArg)
        ? checker.getSymbolAtLocation(selectorArg)
        : undefined
      const selector =
        ts.isArrowFunction(selectorArg) || ts.isFunctionExpression(selectorArg)
          ? selectorArg
          : named && functionOf(named)
      if (!selector) return

      const given = new Set<ts.Symbol>()
      const collectGiven = (node: ts.Node): void => {
        if (ts.isIdentifier(node)) {
          const symbol = checker.getSymbolAtLocation(node)
          if (symbol) given.add(resolve(symbol))
        }
        ts.forEachChild(node, collectGiven)
      }
      collectGiven(n.arguments[0]!)

      const found: Array<{ name: string; kind: string; via: string[] }> = []
      const walked = new Set<ts.Node>()
      const walk = (fn: ts.FunctionLikeDeclaration, via: string[]): void => {
        if (walked.has(fn) || via.length > 4 || !fn.body) return
        walked.add(fn)
        const inside = (node: ts.Node): void => {
          if (ts.isIdentifier(node)) {
            const parent = node.parent
            const isName =
              (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
              (ts.isPropertyAssignment(parent) && parent.name === node) ||
              ((ts.isParameter(parent) || ts.isVariableDeclaration(parent)) && parent.name === node)
            const raw = isName ? undefined : checker.getSymbolAtLocation(node)
            if (raw) {
              const symbol = resolve(raw)
              const declared = symbol.declarations?.[0]
              const local =
                declared !== undefined &&
                declared.getSourceFile() === fn.getSourceFile() &&
                declared.pos >= fn.pos &&
                declared.end <= fn.end
              if (!local && !given.has(symbol)) {
                const kind = hiddenSourceKind(checker, checker.getTypeAtLocation(node))
                if (kind) found.push({ name: node.text, kind, via })
                else if (ts.isCallExpression(parent) && parent.expression === node) {
                  const called = functionOf(symbol)
                  if (called) walk(called, [...via, node.text])
                }
              }
            }
          }
          ts.forEachChild(node, inside)
        }
        inside(fn.body)
      }
      walk(selector, ts.isIdentifier(selectorArg) ? [selectorArg.text] : [])

      for (const hit of found) {
        const mapped = origin.locate(selectorArg.getStart(sf), selectorArg.getWidth(sf), sf.text)
        if (!mapped) continue
        const id = `${mapped[0]}:${hit.name}`
        if (seen.has(id)) continue
        seen.add(id)
        const loc = locAt(origin.text, mapped[0])
        const through =
          hit.via.length > 0 ? ` through ${hit.via.map((v) => `${v}()`).join(' → ')}` : ''
        out.push(
          `${relPath(root, origin.file)}:${loc.line}:${loc.column} - warning: this read's selector ` +
            `reaches the ${hit.kind} '${hit.name}'${through}, which the read was not given. It is ` +
            `run again only when its own source changes, so a change to '${hit.name}' leaves the ` +
            `page as it was. Give the read both: read([…, ${hit.name}], (…, ${hit.name}) => …).\n\n${loc.frame}`,
        )
      }
    }
    visit(sf)
  }
  return out
}

/** Where a generated check file's diagnostics land in its `.stator` source. */
interface Origin {
  file: string
  text: string
  /** Generated span → source span, or undefined for code the compiler
   *  invented. */
  locate(start: number, length: number, generated: string): [number, number] | undefined
}

function virtualOrigin(v: VirtualSource): Origin {
  return {
    file: v.file,
    text: v.text,
    locate(start, length) {
      const m = v.mappings.find(
        (m) => start >= m.generatedOffset && start < m.generatedOffset + m.length,
      )
      if (!m) return undefined
      return [
        m.sourceOffset + (start - m.generatedOffset),
        Math.min(length, m.generatedOffset + m.length - start),
      ]
    },
  }
}

/** A position in a compiled client module, through its source map. A segment
 *  copying source verbatim keeps the column offset inside it; a generated
 *  line (an event listener the template wires) lands on the directive. */
function clientOrigin(c: CompiledClient): Origin {
  const lines = decodeMappings(c.map.mappings)
  const starts = lineStarts(c.text)
  return {
    file: c.file,
    text: c.text,
    locate(start, length, generated) {
      const genStarts = lineStarts(generated)
      const line = lineAt(genStarts, start)
      const col = start - genStarts[line]!
      let seg: [number, number, number] | undefined
      for (const s of lines[line] ?? []) if (s[0] <= col) seg = s
      if (!seg) return undefined
      const [gen, srcLine, srcCol] = seg
      const base = (starts[srcLine] ?? 0) + srcCol
      const delta = col - gen
      const lineEnd = c.text.indexOf('\n', base)
      const verbatim =
        generated.slice(start - delta, start + length) === c.text.slice(base, base + delta + length)
      if (verbatim) return [base + delta, length]
      const end = lineEnd === -1 ? c.text.length : lineEnd
      const word = /^[^\s=]+=\{[^}]*\}|^\S+/.exec(c.text.slice(base, end))
      return [base, word ? word[0].length : 0]
    },
  }
}

function lineStarts(text: string): number[] {
  const out = [0]
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) out.push(i + 1)
  return out
}

function lineAt(starts: number[], offset: number): number {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid]! <= offset) lo = mid
    else hi = mid - 1
  }
  return lo
}

/**
 * A route whose page sends an event with a computed type cannot have its
 * offered events listed, so `/__events` accepts everything its machines
 * handle. Reported once per send, naming every route it leaves open.
 */
async function openRouteWarnings(
  root: string,
  files: string[],
  routesDir: string,
): Promise<string[]> {
  const dir = resolve(root, routesDir)
  if (!existsSync(dir)) return []
  const routes = [
    ...files.filter((f) => f.startsWith(dir)),
    ...(await walkFiles(dir, (f) => /\.(ts|js)$/.test(f) && !/\.stator\.ts$/.test(f))),
  ]
  const bySend = new Map<string, string[]>()
  for (const route of routes) {
    for (const at of (await routeOfferedEvents(route, root)).open) {
      bySend.set(at, [...(bySend.get(at) ?? []), relPath(root, route)])
    }
  }
  return [...bySend].map(
    ([at, opened]) =>
      `${at} - warning: an event is sent with a type the build cannot read, so ` +
      `${opened.join(', ')} accept${opened.length === 1 ? 's' : ''} every event ` +
      `${opened.length === 1 ? 'its' : 'their'} machines handle. Write the type as a literal ` +
      "(`{ type: 'ADD' }`), or branch to one send per type.",
  )
}

/** A diagnostic inside a generated check file, moved onto the `.stator` file
 *  it came from, so the report names the source line. */
function toStatorSource(d: ts.Diagnostic, origins: Map<string, Origin>): ts.Diagnostic {
  if (!d.file || d.start === undefined) return d
  const o = origins.get(d.file.fileName.replace(/\\/g, '/'))
  if (!o) return d
  const at = o.locate(d.start, d.length ?? 0, d.file.text)
  if (!at) return d
  const file = ts.createSourceFile(o.file, o.text, ts.ScriptTarget.Latest)
  return { ...d, file, start: at[0], length: at[1] }
}

/** The author's `<script>` sits in both an island's virtual TSX and its
 *  compiled client module; once mapped back, one error is reported once. */
function dedupe(diagnostics: ts.Diagnostic[]): ts.Diagnostic[] {
  const seen = new Set<string>()
  return diagnostics.filter((d) => {
    if (!d.file || d.start === undefined) return true
    const key = `${d.file.fileName}:${d.start}:${d.code}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function relPath(root: string, p: string): string {
  return relative(root, p).replace(/\\/g, '/') || '.'
}

/** An island's compiled client module, typechecked as written to
 *  `.stator/check/<rel>.client.check.tsx`: the author's `<script>` plus the
 *  wiring the compiler generates for its template (`on:click={pick}` →
 *  `this.pick(e)`), which the virtual TSX does not model. */
interface CompiledClient {
  file: string
  text: string
  code: string
  map: SourceMapV3
}

/** Compile every `.stator` file, keeping the errors, the warnings, and each
 *  island's client module. Errors and warnings are formatted like tsc's
 *  diagnostics (`file:line:col - error`) with the compiler's own code frame. */
async function compileAll(
  root: string,
  files: string[],
): Promise<{ errors: string[]; warnings: string[]; clients: CompiledClient[] }> {
  const errors: string[] = []
  const warnings: string[] = []
  const clients: CompiledClient[] = []
  for (const file of files) {
    const source = await readFile(file, 'utf8')
    const { id, kind } = sourceId(root, file)
    const rel = relative(root, file).replace(/\\/g, '/')
    for (const w of compileWarnings(source)) {
      warnings.push(
        `${rel}:${w.loc.line}:${w.loc.column} - warning: ${w.message}\n\n${w.loc.frame}`,
      )
    }
    try {
      const r = compile(source, {
        id,
        kind,
        resolveRegions: regionResolverFor(file, source),
        sourceMap: { source: rel },
      })
      if (r.isClient && r.clientMap) {
        clients.push({ file, text: source, code: r.clientCode, map: r.clientMap })
      }
    } catch (e) {
      if (!(e instanceof CompileError)) throw e
      errors.push(
        e.loc
          ? `${rel}:${e.loc.line}:${e.loc.column} - error: ${e.message}\n\n${e.loc.frame}`
          : `${rel} - error: ${e.message}`,
      )
    }
  }
  return { errors, warnings, clients }
}

export async function run(ctx: CliContext): Promise<void> {
  const config = await loadConfig(ctx.root)
  await checkStack(ctx.root, {
    ...(ctx.rest[0] ? { dir: ctx.rest[0] } : {}),
    ...(ctx.routesDir ? { routesDir: ctx.routesDir } : {}),
    ...(config.events?.schemas ? { eventSchemas: config.events.schemas } : {}),
  })
}
