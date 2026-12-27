import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { passThroughArgs } from './pass-through.ts'

/** Shared context every command receives. */
export interface CliContext {
  /** App root — where machines/, routes/, static/, dist/ live. Defaults to cwd. */
  root: string
  /** `--port` flag, if given. Final port resolves flag > $PORT > config > 3000. */
  portFlag?: number
  /** `--host` flag, if given: the bind address for dev/start, over `config.host`. */
  hostFlag?: string
  /** What follows the command: its positionals, and for `test` every flag
   *  that is not Stator's own as well, in the order given. */
  rest: string[]
  /** `--previous` flag, if given: `build` diffs machine hashes against this
   *  manifest (the last deployed build's) instead of the one in `dist/`. */
  previousManifest?: string
  /** `--routes` flag, if given: `check` walks the contract check from here. */
  routesDir?: string
}

const COMMANDS = ['dev', 'build', 'start', 'check', 'test', 'build:lib', 'secret'] as const
type Command = (typeof COMMANDS)[number]

const HELP = `stator — the Stator toolchain CLI

Usage: stator <command> [options]

Commands:
  dev              Run the dev server (live reload, inspector)
  build            Compile the app to dist/ (runs \`check\` first)
  start            Serve a built dist/ in production mode
  check [dir]      Typecheck the whole stack (server + generated .stator types), no output;
                   dir narrows the .stator files checked (a library's src)
  test             Run the test suite
  build:lib [dir]  Check, then compile a component library for publishing (default dir: src)
  secret           Print a new secret, for STATOR_SECRET where the app is deployed

Options:
  --root <dir>        App root (default: current directory)
  --port <n>          Listen port for dev/start (default: $PORT or 3000)
  --host <addr>       Bind address for dev/start (dev default: 127.0.0.1;
                      start default: every interface). 0.0.0.0 opens dev to the network
  --previous <path>   build: the last deployed stator-manifest.json, to report which
                      machines' sessions this build resets (default: dist/'s own)
  --routes <dir>      check, build:lib: routes the contract check walks from (default: <dir>/routes)
  -h, --help          Show this help

Environment:
  NODE_ENV defaults to development for dev, test for test, and production for
  build, build:lib and start. A value already set (shell, platform, .env) wins.
`

/** Stator's own options. Anything else on the line belongs to the command. */
const OPTIONS = {
  root: { type: 'string' },
  port: { type: 'string' },
  host: { type: 'string' },
  previous: { type: 'string' },
  routes: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const

const { values, positionals } = parseArgs({
  allowPositionals: true,
  strict: false,
  options: OPTIONS,
})

const command = positionals[0] as Command | undefined

if (values.help || !command) {
  process.stdout.write(HELP)
  process.exit(command ? 0 : values.help ? 0 : 1)
}

if (!COMMANDS.includes(command)) {
  process.stderr.write(`stator: unknown command "${command}"\n\n${HELP}`)
  process.exit(1)
}

const ctx: CliContext = {
  root: resolve(String(values.root ?? process.cwd())),
  portFlag: values.port != null ? Number(values.port) : undefined,
  ...(values.host != null ? { hostFlag: String(values.host) } : {}),
  // `test` hands its arguments to Node's runner, flags included.
  rest: command === 'test' ? passThroughArgs(process.argv.slice(2), OPTIONS) : positionals.slice(1),
  ...(values.previous != null ? { previousManifest: String(values.previous) } : {}),
  ...(values.routes != null ? { routesDir: String(values.routes) } : {}),
}

// Load .env before importing the command — so `stator.config.ts` (imported by
// loadConfig inside the command) can read `process.env.*`. createApp/createDevApp
// load it again for the direct-`server.ts` path; idempotent.
const { loadDotenv } = await import('../server/env.ts')
loadDotenv(ctx.root)

// After .env, so a NODE_ENV there wins; before the command loads, so the
// framework and the app's own modules see it from the start.
const { applyNodeEnv } = await import('./node-env.ts')
applyNodeEnv(command)

// Dynamic import per command so `check` never loads the dev server's watcher, etc.
const { run } = (await import(`./commands/${command.replace(':', '-')}.ts`)) as {
  run: (ctx: CliContext) => Promise<void>
}

try {
  await run(ctx)
} catch (err) {
  process.stderr.write(`stator ${command}: ${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
}
