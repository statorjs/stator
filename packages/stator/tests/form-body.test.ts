import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as v from 'valibot'
import type { StandardSchemaV1 } from '../src/engine/index.ts'
import { createApp, type StatorApp } from '../src/server/create-app.ts'
import { formBody, formBoolean, formList, formNumber } from '../src/server/form-body.ts'

/**
 * `formBody` and its field readers: a posted form is read into the types a
 * route's schema expects, and anything a reader does not recognise is left
 * for the schema to refuse.
 */

describe('formNumber', () => {
  const { read } = formNumber()

  it('reads a plain decimal number', () => {
    assert.equal(read('3'), 3)
    assert.equal(read('-2.5'), -2.5)
    assert.equal(read(' 12 '), 12)
    assert.equal(read('.5'), 0.5)
    assert.equal(read('1e3'), 1000)
    assert.equal(read('0'), 0)
  })

  it('makes an empty field a missing one', () => {
    assert.equal(read(''), undefined)
    assert.equal(read('   '), undefined)
    assert.equal(read(undefined), undefined)
  })

  it('leaves anything else as the string it was', () => {
    for (const text of [
      '0x10',
      'Infinity',
      '-Infinity',
      'NaN',
      '12abc',
      '1,000',
      '+3',
      '1.',
      '1e999',
      'twelve',
    ]) {
      assert.equal(read(text), text)
    }
  })

  it('passes a value that is already a number, or a list, through', () => {
    assert.equal(read(7), 7)
    assert.deepEqual(read(['1', '2']), ['1', '2'])
  })
})

describe('formBoolean', () => {
  const { read } = formBoolean()

  it('reads a field that was not posted as false', () => {
    assert.equal(read(undefined), false)
  })

  it('reads the words for yes and no, in any case', () => {
    for (const text of ['true', '1', 'on', 'yes', 'TRUE', ' On ']) assert.equal(read(text), true)
    for (const text of ['false', '0', 'off', 'no', 'False', ' NO ']) assert.equal(read(text), false)
  })

  it('leaves anything else as the string it was', () => {
    for (const text of ['-1', 'Tony', '', '2', 'agree']) assert.equal(read(text), text)
  })

  it('passes a value that is already a boolean through', () => {
    assert.equal(read(true), true)
    assert.equal(read(false), false)
  })
})

describe('formList', () => {
  const { read } = formList()

  it('makes none, one and several all a list', () => {
    assert.deepEqual(read(undefined), [])
    assert.deepEqual(read('a'), ['a'])
    assert.deepEqual(read(['a', 'b']), ['a', 'b'])
  })
})

describe('formBody', () => {
  const Customer = v.object({ name: v.string(), seats: v.number(), active: v.boolean() })
  const body = formBody(Customer, { seats: formNumber(), active: formBoolean() })
  const check = (value: unknown) =>
    body['~standard'].validate(value) as StandardSchemaV1.Result<unknown>

  it('is a Standard Schema whose output is the wrapped schema’s', () => {
    assert.equal(body['~standard'].version, 1)
    assert.deepEqual(check({ name: 'Ada', seats: '3', active: 'on' }), {
      typed: true,
      value: { name: 'Ada', seats: 3, active: true },
    })
  })

  it('does not change the object it was given', () => {
    const posted = { name: 'Ada', seats: '3' }
    check(posted)
    assert.deepEqual(posted, { name: 'Ada', seats: '3' })
  })

  it('reports what a reader left alone as the schema’s own issue, at the field', () => {
    const issues = check({ name: 'Ada', seats: 'many', active: 'Tony' }).issues ?? []
    assert.deepEqual(
      issues.map((issue) => (issue.path?.[0] as { key: string } | undefined)?.key),
      ['seats', 'active'],
    )
  })

  it('hands a body that is not an object to the schema as it is', () => {
    assert.ok(check('nope').issues)
    assert.ok(check(null).issues)
  })

  it('wraps a schema that answers asynchronously', async () => {
    const Slow: StandardSchemaV1<{ n: number }, { n: number }> = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: async (value) => ({ value: value as { n: number } }),
      },
    }
    const result = await formBody(Slow, { n: formNumber() })['~standard'].validate({ n: '4' })
    assert.deepEqual(result, { value: { n: 4 } })
  })

  it('reads a field the schema narrows to a few values', () => {
    const Step = v.object({ by: v.picklist([1, -1]), agreed: v.literal(true) })
    const step = formBody(Step, { by: formNumber(), agreed: formBoolean() })
    assert.deepEqual(step['~standard'].validate({ by: '-1', agreed: 'on' }), {
      typed: true,
      value: { by: -1, agreed: true },
    })
    assert.ok((step['~standard'].validate({ by: '2' }) as StandardSchemaV1.Result<unknown>).issues)
  })

  it('types a reader against the field it reads', () => {
    // @ts-expect-error `name` is a string in the schema, not a number.
    formBody(Customer, { name: formNumber() })
    // @ts-expect-error `seats` is a number in the schema, not a boolean.
    formBody(Customer, { seats: formBoolean() })
    // @ts-expect-error The schema has no `missing` field.
    formBody(Customer, { missing: formNumber() })
  })
})

describe('a route with a form body', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const root = resolve(here, 'fixtures/form-body')
  const boot = (): Promise<StatorApp> =>
    createApp({ machinesDir: resolve(root, 'machines'), routesDir: resolve(root, 'routes') })
  const post = (app: StatorApp, body: BodyInit, headers: Record<string, string> = {}) =>
    app.fetch(new Request('http://localhost/customer', { method: 'POST', body, headers }))

  it('reads a posted form into the schema’s types', async () => {
    const app = await boot()
    const res = await post(
      app,
      new URLSearchParams([
        ['name', 'Ada'],
        ['seats', '3'],
        ['discount', ''],
        ['active', 'on'],
        ['tags', 'vip'],
      ]),
    )
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), {
      body: { name: 'Ada', seats: 3, active: true, tags: ['vip'] },
    })
  })

  it('reads a box left clear and a list with nothing picked', async () => {
    const app = await boot()
    const res = await post(app, new URLSearchParams({ name: 'Ada', seats: '1' }))
    assert.deepEqual(await res.json(), { body: { name: 'Ada', seats: 1, active: false, tags: [] } })
  })

  it('reads several values of one name, from a multipart form too', async () => {
    const app = await boot()
    const form = new FormData()
    form.set('name', 'Ada')
    form.set('seats', '2')
    form.append('tags', 'new')
    form.append('tags', 'trial')
    const res = await post(app, form)
    assert.deepEqual((await res.json()).body.tags, ['new', 'trial'])
  })

  it('takes a JSON body with the same schema', async () => {
    const app = await boot()
    const res = await post(
      app,
      JSON.stringify({ name: 'Ada', seats: 3, active: true, tags: ['vip'] }),
      {
        'content-type': 'application/json',
      },
    )
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), {
      body: { name: 'Ada', seats: 3, active: true, tags: ['vip'] },
    })
  })

  it('refuses a field it could not read with the schema’s message, at the field', async () => {
    const app = await boot()
    const res = await post(app, new URLSearchParams({ name: 'Ada', seats: '0x10', active: 'Tony' }))
    assert.equal(res.status, 422)
    const { refusal } = (await res.json()) as {
      refusal: { issues: { path: string[]; message: string }[] }
    }
    assert.deepEqual(refusal.issues, [
      { path: ['seats'], message: 'Seats is a number.' },
      { path: ['active'], message: 'Active is yes or no.' },
    ])
  })

  it('refuses an empty required number with the schema’s own message', async () => {
    const app = await boot()
    const res = await post(app, new URLSearchParams({ name: 'Ada', seats: '' }))
    assert.equal(res.status, 422)
    const { refusal } = (await res.json()) as {
      refusal: { issues: { path: string[]; message: string }[] }
    }
    assert.deepEqual(refusal.issues, [{ path: ['seats'], message: 'Seats is a number.' }])
  })
})
