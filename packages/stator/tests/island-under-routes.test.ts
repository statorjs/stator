import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, afterEach, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { discoverRoutes } from '../src/server/route-discovery.ts'

/**
 * An island component kept under `routes/`, next to the page that imports it,
 * has a name that starts with `_`, which says it is not a route: dev and
 * `stator start` both leave it alone and serve the page with the island's
 * script. The build writes the island's browser entry
 * (`x.stator.client.ts`) beside its compiled module in `dist/routes/`, and
 * route discovery must not import that entry in Node. Its own fixture, beside
 * the package so the app resolves `@statorjs/stator` as an installed app does.
 */

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, 'fixtures/.tmp-island-under-routes-app')
const bin = resolve(here, '../src/cli/stator.js')

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const PAGE = `---
import LikeButton from './_like-button.stator'
---
<html><head><title>page</title></head><body><LikeButton /></body></html>
`

const ISLAND = `<like-button>
  <button type="button" on:click={like}>like</button>
</like-button>

<script>
  export class LikeButton extends StatorElement {
    like() {
      this.dataset.liked = 'yes'
    }
  }
</script>
`

interface Served {
  child: ChildProcess
  output: string[]
  base: string
}

/** Run the CLI and wait until it answers `/page`. */
async function serve(args: string[], port: number): Promise<Served> {
  const output: string[] = []
  const child = spawn(process.execPath, [bin, ...args, '--port', String(port)], {
    cwd: root,
    env: {
      ...process.env,
      LOG_LEVEL: 'info',
      NO_COLOR: '1',
      STATOR_SECRET: 'a-secret-for-this-test-and-nothing-else',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout!.on('data', (b) => output.push(String(b)))
  child.stderr!.on('data', (b) => output.push(String(b)))
  let exited = false
  child.on('exit', () => {
    exited = true
  })
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline && !exited) {
    const bound = /localhost:(\d+)/.exec(output.join(''))?.[1]
    if (bound) {
      const base = `http://localhost:${bound}`
      try {
        if ((await fetch(`${base}/page`)).status === 200) return { child, output, base }
      } catch {
        // not listening yet
      }
    }
    await sleep(100)
  }
  child.kill()
  throw new Error(`stator ${args[0]} did not serve /page:\n${output.join('')}`)
}

async function run(args: string[]): Promise<string> {
  const child = spawn(process.execPath, [bin, ...args], {
    cwd: root,
    env: {
      ...process.env,
      NO_COLOR: '1',
      STATOR_SECRET: 'a-secret-for-this-test-and-nothing-else',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  child.stdout.on('data', (b) => {
    out += b
  })
  child.stderr.on('data', (b) => {
    out += b
  })
  const code = await new Promise<number | null>((done) => child.once('exit', done))
  assert.equal(code, 0, out)
  return out
}

/** The page renders the island and loads its script; the island has no URL. */
async function assertServes(base: string): Promise<void> {
  const res = await fetch(`${base}/page`)
  assert.equal(res.status, 200)
  const html = await res.text()
  assert.ok(html.includes('<like-button'), html)
  assert.match(html, /<script type="module" src="[^"]*like-button[^"]*"><\/script>/)
  assert.equal((await fetch(`${base}/like-button`)).status, 404)
}

describe('an island component under routes/', { timeout: 120_000 }, () => {
  before(async () => {
    await rm(root, { recursive: true, force: true })
    for (const [path, text] of Object.entries({
      'package.json': JSON.stringify({ name: 'island-under-routes', type: 'module' }),
      'routes/page.stator': PAGE,
      'routes/_like-button.stator': ISLAND,
    })) {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), text)
    }
  })
  after(() => rm(root, { recursive: true, force: true }))

  it('stator dev serves the page with the island and gives the island no route', {
    timeout: 60_000,
  }, async () => {
    const dev = await serve(['dev'], 55000 + (process.pid % 3000))
    try {
      await assertServes(dev.base)
    } finally {
      dev.child.kill()
    }
  })

  it('stator build then stator start does the same', { timeout: 90_000 }, async () => {
    await run(['build'])
    // The build writes the browser entry beside the compiled island; this is
    // the file route discovery must leave alone.
    await stat(join(root, 'dist/routes/_like-button.stator.client.ts'))
    const start = await serve(['start'], 58000 + (process.pid % 3000))
    try {
      await assertServes(start.base)
    } finally {
      start.child.kill()
    }
  })
})

describe('route discovery: a compiled island browser entry', () => {
  let tmp: string | undefined
  afterEach(async () => {
    if (tmp) await rm(tmp, { recursive: true, force: true })
    tmp = undefined
  })

  it('a name that starts with an underscore is never loaded, file or directory', async () => {
    tmp = await realpath(await mkdtemp(join(tmpdir(), 'stator-island-routes-')))
    await mkdir(join(tmp, '_parts'), { recursive: true })
    await writeFile(join(tmp, '_w.stator.ts'), 'throw new Error("loaded in Node")\n')
    await writeFile(join(tmp, '_parts', 'helper.ts'), 'throw new Error("loaded in Node")\n')
    const loaded: string[] = []
    const routes = await discoverRoutes(tmp, async (file) => {
      loaded.push(file)
      return import(file)
    })
    assert.deepStrictEqual(routes, [])
    assert.deepStrictEqual(loaded, [])
  })

  it('a page’s browser entry is never loaded', async () => {
    tmp = await realpath(await mkdtemp(join(tmpdir(), 'stator-island-routes-')))
    await writeFile(join(tmp, 'w.stator.client.ts'), 'throw new Error("loaded in Node")\n')
    assert.deepStrictEqual(await discoverRoutes(tmp), [])
  })

  it('any other file that exports no route stops the app, and says the two ways out', async () => {
    tmp = await realpath(await mkdtemp(join(tmpdir(), 'stator-island-routes-')))
    await writeFile(join(tmp, 'helper.ts'), 'export const GTE = 1\n')
    await assert.rejects(
      discoverRoutes(tmp),
      /helper\.ts is under routes\/ and exports no route.*check the spelling.*start its name with an underscore/s,
    )
  })
})
