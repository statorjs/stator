// The repo's own sweep from the `reads` names to the 3.1 names: `machines:` and
// `Stator.machines([...])` on routes, `peers:` and `helpers.peers` on machines.
// Not shipped as a `stator` command: an app has a handful of sites and
// `stator check` lists each with its line.
//
//   node scripts/rename-reads.mjs            rewrite in place
//   node scripts/rename-reads.mjs --dry      list what would change
//
// What it renames, by syntax (TypeScript's parser, no type information):
//   - `reads:` in the config of defineRoute / defineApiRoute / defineDataRoute
//   - `reads:` in the config of defineMachine
//   - `{ reads }` destructured from a guard's, action's or selector's helpers
//     inside defineMachine, with every use in that function; `helpers.reads`
//   - `reads:` in the object a `resolveHelpers` function returns
//   - `Stator.reads(` anywhere, including `.stator` files and source held in
//     a string
//   - `reads:` in a string that holds source for exactly one kind of definer
// It ends by listing the code-shaped uses it left, for a person to decide.
//
// The files in KEEP exist to test the deprecated spellings and are skipped.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../packages/stator/package.json', import.meta.url))
const ts = require('typescript')

const dry = process.argv.includes('--dry')
const root = new URL('..', import.meta.url).pathname

const ROOTS = [
  'examples',
  'apps/store',
  'apps/landing',
  'packages/stator/tests',
  'packages/language-server/tests',
]

const KEEP = [
  'packages/stator/tests/reads-aliases.test.ts',
  'packages/stator/tests/reads-aliases.test-d.ts',
  'packages/stator/tests/route-machines-aliases.test.ts',
  'packages/stator/tests/route-machines-aliases.test-d.ts',
  'packages/stator/tests/plain-spread-definitions.test.ts',
  'packages/stator/tests/fixtures/plain-spread/',
  'packages/stator/tests/check.test.ts',
  'packages/stator/tests/client-runtime.test.ts',
  'packages/stator/tests/compiler-route.test.ts',
  'packages/stator/tests/compiler-island-fence.test.ts',
  'packages/stator/tests/virtual-code-typecheck.test.ts',
  'packages/stator/tests/data-route-reads-typing.test-d.ts',
  'packages/stator/tests/define-data-route.test.ts',
  'packages/stator/tests/fixtures/define-data-route/routes/board-legacy.ts',
  'packages/language-server/tests/diagnostics.test.ts',
  'packages/language-server/tests/language-plugin.test.ts',
]

const ROUTE_DEFINERS = new Set(['defineRoute', 'defineApiRoute', 'defineDataRoute'])

function calleeName(call) {
  const e = call.expression
  if (ts.isIdentifier(e)) return e.text
  if (ts.isPropertyAccessExpression(e)) return e.name.text
  return undefined
}

function propName(p) {
  if (!p.name) return undefined
  if (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) return p.name.text
  return undefined
}

function renameProp(obj, to, sf, edits) {
  if (obj.properties.some((p) => propName(p) === to)) return
  for (const p of obj.properties) {
    if (propName(p) !== 'reads') continue
    if (ts.isPropertyAssignment(p)) {
      edits.push([p.name.getStart(sf), p.name.getEnd(), to])
    } else if (ts.isShorthandPropertyAssignment(p)) {
      edits.push([p.name.getStart(sf), p.name.getEnd(), `${to}: reads`])
    }
  }
}

/** Is this identifier a use of a variable, and not a property name? */
function isReference(id) {
  const p = id.parent
  if (ts.isPropertyAccessExpression(p) && p.name === id) return false
  if (ts.isPropertyAssignment(p) && p.name === id) return false
  if (ts.isBindingElement(p) && p.propertyName === id) return false
  if (ts.isPropertySignature(p) || ts.isMethodDeclaration(p)) return false
  return true
}

function renameHelpersIn(fn, sf, edits) {
  let bound = false
  for (const param of fn.parameters) {
    if (!ts.isObjectBindingPattern(param.name)) continue
    for (const el of param.name.elements) {
      if (el.propertyName) {
        if (ts.isIdentifier(el.propertyName) && el.propertyName.text === 'reads') {
          edits.push([el.propertyName.getStart(sf), el.propertyName.getEnd(), 'peers'])
        }
      } else if (ts.isIdentifier(el.name) && el.name.text === 'reads') {
        edits.push([el.name.getStart(sf), el.name.getEnd(), 'peers'])
        bound = true
      }
    }
  }
  if (!bound || !fn.body) return
  const walk = (n) => {
    if (ts.isIdentifier(n) && n.text === 'reads' && isReference(n)) {
      if (ts.isShorthandPropertyAssignment(n.parent)) {
        edits.push([n.getStart(sf), n.getEnd(), 'reads: peers'])
      } else {
        edits.push([n.getStart(sf), n.getEnd(), 'peers'])
      }
    }
    ts.forEachChild(n, walk)
  }
  walk(fn.body)
}

function returnedObject(fn) {
  let body = fn.body
  if (!body) return undefined
  while (ts.isParenthesizedExpression(body)) body = body.expression
  if (ts.isObjectLiteralExpression(body)) return body
  if (ts.isBlock(body)) {
    for (const s of body.statements) {
      if (ts.isReturnStatement(s) && s.expression) {
        let e = s.expression
        while (ts.isParenthesizedExpression(e)) e = e.expression
        if (ts.isObjectLiteralExpression(e)) return e
      }
    }
  }
  return undefined
}

function sourceInString(text) {
  let out = text.replace(/\bStator\.reads\(/g, 'Stator.machines(')
  if (/\breads:/.test(out)) {
    const route = /\bdefine(Route|ApiRoute|DataRoute)\(/.test(out)
    const machine = /\bdefineMachine\(/.test(out)
    if (route && !machine) out = out.replace(/\breads:/g, 'machines:')
    else if (machine && !route) out = out.replace(/\breads:/g, 'peers:')
  }
  return out
}

function rewriteTs(file, text) {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind)
  const edits = []

  const inMachine = (n) => {
    if (ts.isFunctionLike(n)) renameHelpersIn(n, sf, edits)
    if (
      ts.isPropertyAccessExpression(n) &&
      n.name.text === 'reads' &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === 'helpers'
    ) {
      edits.push([n.name.getStart(sf), n.name.getEnd(), 'peers'])
    }
    ts.forEachChild(n, inMachine)
  }

  const visit = (n) => {
    if (ts.isCallExpression(n)) {
      const name = calleeName(n)
      const arg = n.arguments[0]
      if (arg && ts.isObjectLiteralExpression(arg)) {
        if (ROUTE_DEFINERS.has(name)) renameProp(arg, 'machines', sf, edits)
        if (name === 'defineMachine') {
          renameProp(arg, 'peers', sf, edits)
          inMachine(arg)
        }
      }
    }
    if (ts.isPropertyAssignment(n) && propName(n) === 'resolveHelpers') {
      if (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer)) {
        const obj = returnedObject(n.initializer)
        if (obj) renameProp(obj, 'peers', sf, edits)
      }
    }
    if (
      ts.isStringLiteral(n) ||
      ts.isNoSubstitutionTemplateLiteral(n) ||
      ts.isTemplateHead(n) ||
      ts.isTemplateMiddle(n) ||
      ts.isTemplateTail(n)
    ) {
      const raw = text.slice(n.getStart(sf), n.getEnd())
      const next = sourceInString(raw)
      if (next !== raw) edits.push([n.getStart(sf), n.getEnd(), next])
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)

  // A template literal's pieces are visited one at a time, so a `reads:` in
  // one piece and its definer in another is caught here, on the whole literal.
  const whole = (n) => {
    if (ts.isTemplateExpression(n)) {
      const raw = text.slice(n.getStart(sf), n.getEnd())
      const route = /\bdefine(Route|ApiRoute|DataRoute)\(/.test(raw)
      const machine = /\bdefineMachine\(/.test(raw)
      const to = route && !machine ? 'machines:' : machine && !route ? 'peers:' : undefined
      if (to) {
        for (const piece of [n.head, ...n.templateSpans.map((s) => s.literal)]) {
          const start = piece.getStart(sf)
          const rawPiece = text.slice(start, piece.getEnd())
          for (const m of rawPiece.matchAll(/\breads:/g)) {
            edits.push([start + m.index, start + m.index + m[0].length, to])
          }
        }
      }
    }
    ts.forEachChild(n, whole)
  }
  whole(sf)

  // Drop an edit that lies inside another (a string rewritten whole and then
  // piecewise), apply the rest from the end.
  edits.sort((a, b) => a[0] - b[0] || b[1] - a[1])
  const kept = []
  for (const e of edits) {
    const last = kept[kept.length - 1]
    if (last && e[0] < last[1]) {
      if (e[0] === last[0] && e[1] === last[1]) continue
      // The inner edit is already covered when the outer one is a whole-string
      // rewrite; when the outer is the unchanged literal, keep the inner.
      continue
    }
    kept.push(e)
  }
  let out = text
  for (const [start, end, replacement] of kept.reverse()) {
    out = out.slice(0, start) + replacement + out.slice(end)
  }
  // Comments and anything else the parser does not hand over as a node.
  return out.replace(/\bStator\.reads\(/g, 'Stator.machines(')
}

function rewriteStator(text) {
  return text.replace(/\bStator\.reads\(/g, 'Stator.machines(')
}

const files = execFileSync('git', ['ls-files', '--', ...ROOTS], { cwd: root, encoding: 'utf8' })
  .split('\n')
  .filter((f) => /\.(ts|tsx|stator)$/.test(f))
  .filter((f) => !f.endsWith('.d.ts'))
  .filter((f) => !KEEP.some((k) => (k.endsWith('/') ? f.startsWith(k) : f === k)))

let changed = 0
const left = []
for (const file of files) {
  const before = readFileSync(root + file, 'utf8')
  if (!/\breads\b/.test(before)) continue
  const after = file.endsWith('.stator') ? rewriteStator(before) : rewriteTs(file, before)
  if (after !== before) {
    changed++
    if (dry) console.log(`would rewrite ${file}`)
    else writeFileSync(root + file, after)
  }
  after.split('\n').forEach((line, i) => {
    if (/\breads\s*:|[{,]\s*reads\s*[},]|\.reads\b|\breads\./.test(line)) {
      left.push(`${file}:${i + 1}: ${line.trim().slice(0, 140)}`)
    }
  })
}

console.log(`${dry ? 'would rewrite' : 'rewrote'} ${changed} of ${files.length} files`)
if (left.length > 0) {
  console.log(`\n${left.length} code-shaped uses left for a person to decide:`)
  for (const l of left) console.log(`  ${l}`)
}
