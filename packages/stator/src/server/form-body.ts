import type { StandardSchemaV1 } from '../engine/index.ts'

/**
 * How one posted field is read before a route's schema sees it. `T` is the
 * type the field has in the schema, so `formNumber()` on a field the schema
 * types as a string is a type error.
 */
export interface FormField<T = unknown> {
  /** What the field becomes. `undefined` is a field with no value. */
  readonly read: (sent: unknown) => unknown
  /** Carries `T` for the check against the schema. Never set. */
  readonly reads?: T
}

/** A plain decimal number, as `type="number"` allows it: an optional minus,
 *  digits with an optional fraction, an optional exponent. */
const DECIMAL = /^-?(\d+(\.\d+)?|\.\d+)(e[+-]?\d+)?$/i

const TRUE = new Set(['true', '1', 'on', 'yes'])
const FALSE = new Set(['false', '0', 'off', 'no'])

/**
 * A number typed into a form. A posted string that is a plain decimal number
 * becomes that number. An empty one becomes a missing field, so the schema
 * says whether the field is required. Any other string is left as it is, and
 * the schema's own number check refuses it. Hex, `Infinity` and a number
 * followed by other text are all "any other string".
 *
 * `T` follows the field, so a field the schema narrows to a few numbers
 * (`v.picklist([1, -1])`) takes this reader as a plain number field does.
 */
export function formNumber<T extends number = number>(): FormField<T> {
  return {
    read(sent) {
      if (typeof sent !== 'string') return sent
      const text = sent.trim()
      if (text === '') return undefined
      if (!DECIMAL.test(text)) return sent
      const value = Number(text)
      return Number.isFinite(value) ? value : sent
    },
  }
}

/**
 * A yes or no from a form. A field that was not posted is `false`, which is
 * what a checkbox left clear sends. A posted `false`, `0`, `off` or `no` is
 * `false`, and a posted `true`, `1`, `on` or `yes` is `true`, in any case.
 * Any other string is left as it is, and the schema's boolean check refuses
 * it.
 */
export function formBoolean<T extends boolean = boolean>(): FormField<T> {
  return {
    read(sent) {
      if (sent === undefined) return false
      if (typeof sent !== 'string') return sent
      const text = sent.trim().toLowerCase()
      if (TRUE.has(text)) return true
      if (FALSE.has(text)) return false
      return sent
    },
  }
}

/**
 * A field that may be posted any number of times: a `<select multiple>`, or
 * checkboxes that share a name. A form sends such a name once for each value
 * picked, so the body holds a string for one value, a list for several and
 * nothing for none. This makes all three a list.
 */
export function formList<T extends string = string>(): FormField<T[]> {
  return {
    read(sent) {
      if (sent === undefined) return []
      return Array.isArray(sent) ? sent : [sent]
    },
  }
}

/** The fields of a schema's input that can be given a reader, each typed by
 *  what the schema expects there. */
type FieldsOf<S extends StandardSchemaV1> = {
  [K in keyof StandardSchemaV1.InferInput<S>]?: FormField<
    NonNullable<StandardSchemaV1.InferInput<S>[K]>
  >
}

/**
 * A route `body` that reads a posted form into the types a schema expects.
 * A form sends text, so a number arrives as its digits and a checkbox as
 * `on` or not at all. `fields` names the ones to read, and `schema` then
 * checks the result as it would check anything else:
 *
 *     body: formBody(Customer, { seats: formNumber(), active: formBoolean() })
 *
 * The schema is any Standard Schema, and is the same one a machine event or a
 * JSON caller would use. A value that already has its type passes through, so
 * the route accepts a JSON body as well. Rules about the value (a minimum, a
 * whole number) stay in the schema.
 */
export function formBody<S extends StandardSchemaV1>(
  schema: S,
  fields: FieldsOf<S>,
): StandardSchemaV1<unknown, StandardSchemaV1.InferOutput<S>> {
  type Checked = ReturnType<
    StandardSchemaV1<unknown, StandardSchemaV1.InferOutput<S>>['~standard']['validate']
  >
  const readers = Object.entries(fields as Record<string, FormField | undefined>).filter(
    (entry): entry is [string, FormField] => entry[1] !== undefined,
  )
  return {
    '~standard': {
      version: 1,
      vendor: 'stator',
      validate(value) {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
          return schema['~standard'].validate(value) as Checked
        }
        const body: Record<string, unknown> = { ...(value as Record<string, unknown>) }
        for (const [name, field] of readers) {
          // Assigned even when there is nothing: a schema answers a field that
          // is `undefined` with the app's own message for it, where a key that
          // is absent gets the validator's generic one.
          body[name] = field.read(body[name])
        }
        return schema['~standard'].validate(body) as Checked
      },
    },
  }
}
