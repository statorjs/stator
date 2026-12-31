import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

/**
 * An app says its claims type once, by adding to `Register`. The addition
 * holds for the whole program, and the framework is compiled from source
 * inside the app's program, so the app's claims type reaches the framework's
 * own files too. A framework type that took the registered claims where it
 * meant `unknown` would then fail to compile in every app that registers,
 * and nothing here would notice: these tests register nothing.
 *
 * So this compiles an app that registers its claims, with the framework's
 * source, and takes any diagnostic at all as a failure. The app is held in
 * memory: on disk it would register its claims for every other test.
 */

const here = dirname(fileURLToPath(import.meta.url))
const src = resolve(here, '../src')
const dir = resolve(here, 'fixtures/registered-claims-app')
const machineEntry = resolve(src, 'engine/index.ts')
const serverEntry = resolve(src, 'server/index.ts')

const REGISTER = `
import type {} from '${machineEntry}'

declare module '${machineEntry}' {
  interface Register {
    claims: { staffId: number; org: string; role: 'admin' | 'member' }
  }
}
`

const APP = `
import { browserAllowed, defineMachine, events } from '${machineEntry}'
import { defineFlow, endSessions, Sessions, to } from '${serverEntry}'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
declare function is<A, B>(...ok: Equal<A, B> extends true ? [] : [never]): void
type Staff = { staffId: number; org: string; role: 'admin' | 'member' }

export const Board = defineMachine({
  name: 'Board',
  lifecycle: 'shared',
  access: (claims: Staff | undefined) => claims?.role === 'admin',
  events: events({ CLOSE: browserAllowed() }),
  context: { open: true },
  initial: 'idle',
  states: {
    idle: {
      on: {
        CLOSE: {
          // No type argument: the sender's claims are the registered ones.
          when: (_ctx, _ev, { sender }) => {
            const who = sender()
            if (who.system) return true
            is<typeof who.claims, Staff | undefined>()
            return who.claims?.role === 'admin'
          },
          do: (ctx) => {
            ctx.open = false
          },
        },
      },
    },
  },
  selectors: {},
})

export const signedIn = defineFlow({
  from: Sessions,
  event: 'claimsChanged',
  when: (_changed, { who }) => {
    const me = who.claims()
    is<typeof me, Staff | undefined>()
    return me
  },
  send: () => to(Board, { type: 'CLOSE' }),
})

// The match is checked against the registered claims, with nothing named.
endSessions({ staffId: 7 })
// @ts-expect-error — a string where the claim is a number
endSessions({ staffId: 'seven' })
// @ts-expect-error — a field the claims have not
endSessions({ staffID: 7 })

// A rule written for some other claims type does not fit the app's.
defineMachine({
  name: 'Wrong',
  lifecycle: 'shared',
  // @ts-expect-error — not the registered claims
  access: (claims: { other: string } | undefined) => claims?.other === 'x',
  context: {},
  initial: 'idle',
  states: { idle: {} },
  selectors: {},
})
`

describe('an app that registers its claims type', () => {
  it('compiles, and so does every framework file it brings in', { timeout: 120_000 }, () => {
    const files = new Map([
      [resolve(dir, 'claims.d.ts'), REGISTER],
      [resolve(dir, 'app.ts'), APP],
    ])
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      allowImportingTsExtensions: true,
      skipLibCheck: true,
      types: ['node'],
    }
    const host = ts.createCompilerHost(options)
    const readFile = host.readFile.bind(host)
    const fileExists = host.fileExists.bind(host)
    const getSourceFile = host.getSourceFile.bind(host)
    host.readFile = (name) => files.get(resolve(name)) ?? readFile(name)
    host.fileExists = (name) => files.has(resolve(name)) || fileExists(name)
    host.getSourceFile = (name, languageVersion, ...rest) => {
      const text = files.get(resolve(name))
      return text === undefined
        ? getSourceFile(name, languageVersion, ...rest)
        : ts.createSourceFile(name, text, languageVersion, true)
    }
    const program = ts.createProgram([...files.keys()], options, host)
    const found = ts.getPreEmitDiagnostics(program).map((d) => {
      const where = d.file
        ? `${d.file.fileName.replace(/.*packages\/stator\//, '')}:${
            d.file.getLineAndCharacterOfPosition(d.start ?? 0).line + 1
          }`
        : ''
      return `${where} ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`
    })
    assert.deepEqual(found, [])
    // The framework's files were part of what was checked.
    const checked = program.getSourceFiles().filter((f) => f.fileName.startsWith(src)).length
    assert.ok(checked > 50, `only ${checked} framework files were compiled`)
  })
})
