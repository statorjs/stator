import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { compile } from '../src/compiler/compile.ts'
import { scanForms } from '../src/compiler/form-check.ts'
import { toVirtualCode } from '../src/compiler/virtual-code.ts'
import { compileWarnings, UNCHECKED_FORM_WARNING } from '../src/compiler/warnings.ts'

/**
 * A form bound with `machine.submit(...)` is checked against its event: real
 * tsc over the virtual TSX, with each diagnostic moved back onto the
 * `.stator` source the way `stator check` moves it.
 */

const here = dirname(fileURLToPath(import.meta.url))
const dir = resolve(here, '.tmp-form-check')

after(() => {
  rmSync(dir, { recursive: true, force: true })
})

const DESK = `
import { defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'

export default defineMachine({
  name: 'Desk',
  lifecycle: 'session',
  events: events({
    REGISTER: v.object({
      name: v.string(),
      email: v.string(),
      seats: v.number(),
      updates: v.boolean(),
      note: v.optional(v.string()),
    }),
    RENAME: v.object({ id: v.string(), name: v.string() }),
    PROFILE: v.object({
      plan: v.picklist(['free', 'pro']),
      days: v.array(v.string()),
      address: v.object({ city: v.string() }),
    }),
  }),
  context: {},
  initial: 'open',
  states: { open: { on: { REGISTER: {}, RENAME: {}, PROFILE: {} } } },
})
`

const page = (form: string): string => `---
import Desk from './desk.ts'
const [desk] = Stator.machines([Desk])
---
${form}
`

const GOOD = `<form on:submit={desk.submit('REGISTER')}>
  <input name="name" required />
  <input name="email" type="email">
  <input name="seats" type="number" min="1" />
  <label><input name="updates" type="checkbox" /> Updates</label>
  <p error:for="email"></p>
  <button>Register</button>
</form>`

const CASES: Record<string, string> = {
  good: page(GOOD),
  missing: page(`<form on:submit={desk.submit('REGISTER')}>
  <input name="name" />
  <input name="seats" type="number" />
  <input name="updates" type="checkbox" />
</form>`),
  'wrong-type': page(GOOD.replace('type="number" ', '')),
  extra: page(GOOD.replace('<button>', '<input name="updatse" type="checkbox" /><button>')),
  'bad-event': page(`<form on:submit={desk.submit('REGISTR')}><input name="name" /></form>`),
  fixed: page(`<form on:submit={desk.submit('RENAME', { id: 'r1' })}><input name="name" /></form>`),
  'fixed-missing': page(`<form on:submit={desk.submit('RENAME')}><input name="name" /></form>`),
  shapes: page(`<form on:submit={desk.submit('PROFILE')}>
  <select name="plan"><option value="free">Free</option><option value="pro">Pro</option></select>
  <input name="days" type="checkbox" value="mon" /><input name="days" type="checkbox" value="tue" />
  <input name="address.city" />
</form>`),
  'bad-option': page(`<form on:submit={desk.submit('PROFILE')}>
  <select name="plan"><option value="free">Free</option><option value="team">Team</option></select>
  <input name="days[]" /><input name="address.city" />
</form>`),
  component: page(
    `<form on:submit={desk.submit('RENAME', { id: 'r1' })}><TextField name="name" /></form>`,
  ).replace('---\n<form', 'const TextField = (_props: { name: string }): any => null\n---\n<form'),
  'mapped-options': page(`<form on:submit={desk.submit('PROFILE')}>
  <select name="plan">{['free', 'pro'].map((p) => <option value={p}>{p}</option>)}</select>
  <input name="days[]" /><input name="address.city" />
</form>`),
  either:
    page(`<form on:submit={Math.random() > 2 ? desk.submit('RENAME', { id: 'r1' }) : desk.submit('RENAME')}>
  <input name="name" />
</form>`),
  // A component renders controls, and its type says which.
  'fields.stator': `---
---
<label>Name <input name="name" /></label>
`,
  'extra-fields.stator': `---
---
<input name="name" /><input name="nickname" />
`,
  'number-fields.stator': `---
---
<input name="name" type="number" />
`,
  'child-fields': page(
    `<form on:submit={desk.submit('RENAME', { id: 'r1' })}><Fields /></form>`,
  ).replace(
    "import Desk from './desk.ts'",
    "import Desk from './desk.ts'\nimport Fields from './fields.stator'",
  ),
  'child-missing': page(`<form on:submit={desk.submit('RENAME')}><Fields /></form>`).replace(
    "import Desk from './desk.ts'",
    "import Desk from './desk.ts'\nimport Fields from './fields.stator'",
  ),
  'child-extra': page(
    `<form on:submit={desk.submit('RENAME', { id: 'r1' })}><Fields /></form>`,
  ).replace(
    "import Desk from './desk.ts'",
    "import Desk from './desk.ts'\nimport Fields from './extra-fields.stator'",
  ),
  'child-wrong-type': page(
    `<form on:submit={desk.submit('RENAME', { id: 'r1' })}><Fields /></form>`,
  ).replace(
    "import Desk from './desk.ts'",
    "import Desk from './desk.ts'\nimport Fields from './number-fields.stator'",
  ),
  // A form shown only when a prop is there is checked with the prop as the
  // markup around it has narrowed it.
  narrowed: `---
import type { InstanceOf } from '@statorjs/stator/template'
import type Desk from './desk.ts'
const { desk } = Stator.props<{ desk?: InstanceOf<typeof Desk> }>()
---
{desk ? <form on:submit={desk.submit('RENAME', { id: 'r1' })}><input name="name" /></form> : null}
`,
  'narrowed-missing': `---
import type { InstanceOf } from '@statorjs/stator/template'
import type Desk from './desk.ts'
const { desk } = Stator.props<{ desk?: InstanceOf<typeof Desk> }>()
---
{desk ? <form on:submit={desk.submit('RENAME')}><input name="name" /></form> : null}
`,
  dynamic: page(`<form on:submit={desk.submit('REGISTER')}>
  {['name', 'email'].map((n) => <input name={n} />)}
</form>`),
  plain: page(
    `<form on:submit={() => desk.send({ type: 'RENAME', id: 'a', name: 'b' })}><input name="zzz" /></form>`,
  ),
}

interface Found {
  message: string
  /** The source text the diagnostic lands on, or `null` when it has no place
   *  in the source. */
  at: string | null
}

function check(): Map<string, Found[]> {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'desk.ts'), DESK)
  const emitted = new Map<
    string,
    { file: string; src: string; v: ReturnType<typeof toVirtualCode> }
  >()
  for (const [name, src] of Object.entries(CASES)) {
    const v = toVirtualCode(src, { ambient: 'project' })
    const file = join(dir, `${name}.tsx`)
    writeFileSync(file, v.tsx.code)
    emitted.set(name, { file, src, v })
  }
  const program = ts.createProgram(
    [...emitted.values()].map((e) => e.file),
    {
      strict: true,
      jsx: ts.JsxEmit.Preserve,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowImportingTsExtensions: true,
      noEmit: true,
      skipLibCheck: true,
    },
  )
  const out = new Map<string, Found[]>()
  for (const [name, { file, src, v }] of emitted) {
    const source = program.getSourceFile(file)!
    out.set(
      name,
      program.getSemanticDiagnostics(source).map((d) => {
        const start = d.start ?? 0
        const m = v.tsx.mappings.find(
          (m) => start >= m.generatedOffset && start < m.generatedOffset + m.length,
        )
        const from = m ? m.sourceOffset + (start - m.generatedOffset) : -1
        const length = m ? Math.min(d.length ?? 0, m.generatedOffset + m.length - start) : 0
        return {
          message: ts.flattenDiagnosticMessageText(d.messageText, ' '),
          at: m ? src.slice(from, from + length) : null,
        }
      }),
    )
  }
  return out
}

const found = check()
const of = (name: string): Found[] => found.get(name)!

describe('a form checked against its event', () => {
  it('a form whose controls match the event is clean', () => {
    assert.deepStrictEqual(of('good'), [])
  })

  it('a field with no control is an error on the form tag', () => {
    const errors = of('missing')
    assert.equal(errors.length, 1)
    assert.match(errors[0]!.message, /Property 'email' is missing/)
    assert.equal(errors[0]!.at, 'form')
  })

  it('a control of the wrong type is an error on its name', () => {
    const errors = of('wrong-type')
    assert.equal(errors.length, 1)
    assert.match(errors[0]!.message, /Type 'string' is not assignable to type 'number/)
    assert.equal(errors[0]!.at, 'seats')
  })

  it('a control the event has no field for is an error on its name', () => {
    const errors = of('extra')
    assert.equal(errors.length, 1)
    assert.match(errors[0]!.message, /'updatse' does not exist/)
    assert.equal(errors[0]!.at, 'updatse')
  })

  it('an event the machine does not have is an error on the name', () => {
    const errors = of('bad-event')
    assert.ok(errors.length > 0)
    assert.ok(
      errors.every((e) => e.at === "'REGISTR'"),
      JSON.stringify(errors),
    )
  })

  it('a fixed field needs no control, and is needed when it is not fixed', () => {
    assert.deepStrictEqual(of('fixed'), [])
    const errors = of('fixed-missing')
    assert.equal(errors.length, 1)
    assert.match(errors[0]!.message, /Property 'id' is missing/)
  })

  it('reads a select, a checkbox group and a dotted name', () => {
    assert.deepStrictEqual(of('shapes'), [])
  })

  it('an option the event does not accept is an error on the select', () => {
    const errors = of('bad-option')
    assert.equal(errors.length, 1)
    assert.match(errors[0]!.message, /"team"/)
    assert.equal(errors[0]!.at, 'plan')
  })

  it('a select whose options come from data is not compared by type', () => {
    assert.deepStrictEqual(of('mapped-options'), [])
  })

  it('a form bound to one of two events is checked against each', () => {
    const errors = of('either')
    assert.equal(errors.length, 1)
    assert.match(errors[0]!.message, /Property 'id' is missing/)
    assert.equal(errors[0]!.at, 'form')
  })

  it('a component with a literal name counts as a control of unknown type', () => {
    assert.deepStrictEqual(of('component'), [])
  })

  it('a component in a form supplies the controls it renders', () => {
    assert.deepStrictEqual(of('fields.stator'), [])
    assert.deepStrictEqual(of('child-fields'), [])
  })

  it('a field neither the form nor its components supply is an error on the form tag', () => {
    const errors = of('child-missing')
    assert.equal(errors.length, 1, JSON.stringify(errors))
    assert.match(errors[0]!.message, /Property 'id' is missing/)
    assert.equal(errors[0]!.at, 'form')
  })

  it('a control a component renders that the event has no field for is an error on its tag', () => {
    const errors = of('child-extra')
    assert.equal(errors.length, 1, JSON.stringify(errors))
    assert.equal(errors[0]!.at, 'Fields')
  })

  it('a control of the wrong type in a component is an error on its tag', () => {
    const errors = of('child-wrong-type')
    assert.equal(errors.length, 1, JSON.stringify(errors))
    assert.equal(errors[0]!.at, 'Fields')
  })

  it('a form inside a branch that narrows a prop is checked with it narrowed', () => {
    assert.deepStrictEqual(of('narrowed'), [])
    const errors = of('narrowed-missing')
    assert.equal(errors.length, 1, JSON.stringify(errors))
    assert.match(errors[0]!.message, /Property 'id' is missing/)
    assert.equal(errors[0]!.at, 'form')
  })

  it('a form whose controls are rendered by a callback is not checked', () => {
    assert.deepStrictEqual(of('dynamic'), [])
  })

  it('a form bound with send is not checked', () => {
    assert.deepStrictEqual(of('plain'), [])
  })
})

describe('scanForms', () => {
  it('names the control that makes a form dynamic', () => {
    const text = `<form on:submit={d.submit('X')}><input name={n} /></form>`
    const [form] = scanForms(text)
    assert.equal(text.slice(form!.dynamic!, form!.dynamic! + 5), 'input')
  })

  it('skips disabled controls, plain buttons, file inputs and unnamed controls', () => {
    const [form] = scanForms(
      `<form on:submit={d.submit('X')}><input name="a" disabled /><input type="button" name="b" /><input type="file" name="c" /><input /><button type="button" name="e">x</button><button>go</button><input name="kept" /></form>`,
    )
    assert.deepStrictEqual([...form!.fields.keys()], ['kept'])
  })

  it('reads named submit buttons as one field with their values', () => {
    const [form] = scanForms(
      `<form on:submit={d.submit('X')}><button name="intent" value="draft">Save</button><button name="intent" value="publish">Publish</button><button name="plain">x</button><input type="submit" name="legacy" /></form>`,
    )
    const types = Object.fromEntries([...form!.fields].map(([k, f]) => [k, f.type]))
    assert.deepStrictEqual(types, { intent: '"draft" | "publish"', plain: '""', legacy: 'any' })
  })

  it('types each kind of control', () => {
    const [form] = scanForms(
      `<form on:submit={d.submit('X')}>
        <input name="t" /><textarea name="ta"></textarea><input name="n" type="range" />
        <input name="c" type="checkbox" /><input name="r" type="radio" value="a" /><input name="r" type="radio" value="b" />
        <select name="m" multiple><option value="x">x</option></select>
        <select name="s">{opts}</select><input name="tags[]" /><input name="u" type={kind} />
      </form>`,
    )
    const types = Object.fromEntries([...form!.fields].map(([k, f]) => [k, f.type]))
    assert.deepStrictEqual(types, {
      t: 'string',
      ta: 'string',
      n: 'number',
      c: 'boolean',
      r: '"a" | "b"',
      m: 'Array<"x">',
      s: 'any',
      tags: 'Array<string>',
      u: 'any',
    })
  })
})

describe('what the compiler says about a form', () => {
  it('warns that a form built from data is not checked, at the control', () => {
    const src = CASES.dynamic!
    const warnings = compileWarnings(src)
    assert.equal(warnings.length, 1)
    assert.equal(warnings[0]!.message, UNCHECKED_FORM_WARNING)
    assert.equal(src.slice(warnings[0]!.offset, warnings[0]!.offset + 5), 'input')
  })

  it('does not warn about a form it can check', () => {
    assert.deepStrictEqual(compileWarnings(CASES.good!), [])
  })

  it('refuses a file input in a form bound with machine.submit', () => {
    assert.throws(
      () =>
        compile(
          page(`<form on:submit={desk.submit('RENAME')}><input name="f" type="file" /></form>`),
          { kind: 'route' },
        ),
      /a file input cannot be in a form bound with machine\.submit/,
    )
  })

  it('accepts a file input in a form posted to a route', () => {
    compile(
      page(
        `<form method="post" action="/upload" data-stator-enhance><input name="f" type="file" /></form>`,
      ),
      {
        kind: 'route',
      },
    )
  })
})
