import type { StandardSchemaV1 } from '../../../../src/engine/index.ts'

/** How many times any schema here has been asked. */
export const calls = { n: 0 }

/**
 * A hand-written Standard Schema for an object: one function per declared
 * field, each returning the field's output or a message. Keys it does not
 * declare are dropped, as a validator's plain object does.
 */
export function object<Out extends object, In = Out>(
  fields: { [K in keyof Out]: (value: unknown) => { value: Out[K] } | { message: string } },
  opts: { async?: boolean } = {},
): StandardSchemaV1<In, Out> {
  const run = (input: unknown): StandardSchemaV1.Result<Out> => {
    calls.n++
    const given = input as Record<string, unknown>
    const out: Record<string, unknown> = {}
    const issues: StandardSchemaV1.Issue[] = []
    for (const [key, check] of Object.entries(fields) as Array<
      [string, (value: unknown) => { value: unknown } | { message: string }]
    >) {
      const result = check(given[key])
      if ('message' in result) issues.push({ message: result.message, path: [{ key }] })
      else if (result.value !== undefined) out[key] = result.value
    }
    return issues.length > 0 ? { issues } : { value: out as Out }
  }
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: (input) => (opts.async ? Promise.resolve(run(input)) : run(input)),
    },
  }
}

export const string = (v: unknown) =>
  typeof v === 'string' ? { value: v } : { message: 'Expected a string.' }
export const number = (v: unknown) =>
  typeof v === 'number' ? { value: v } : { message: 'Expected a number.' }
/** A string on the way in, a Date for the machine. */
export const isoDate = (v: unknown) =>
  typeof v === 'string' && !Number.isNaN(Date.parse(v))
    ? { value: new Date(v) }
    : { message: 'Expected a date.' }

/** Fails with `count` issues, whatever it is given. */
export function alwaysFails(count: number): StandardSchemaV1<unknown, object> {
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: () => ({
        issues: Array.from({ length: count }, (_, i) => ({
          message: `Problem ${i}.`,
          path: ['items', i],
        })),
      }),
    },
  }
}

/** Succeeds with something that is not an object. */
export const notAnObject = {
  '~standard': { version: 1, vendor: 'test', validate: () => ({ value: 'text' }) },
} as unknown as StandardSchemaV1<unknown, object>
