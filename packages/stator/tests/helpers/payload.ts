import type { StandardSchemaV1 } from '../../src/engine/index.ts'

/**
 * A schema that takes any payload and types it as `T`, coming in and going out. For a test whose
 * machine needs events and is not about checking them: a real app's events
 * have real schemas.
 */
export function payload<T extends object>(): StandardSchemaV1<T, T> {
  return {
    '~standard': {
      version: 1,
      vendor: 'stator-tests',
      validate: (value) => ({ value: value as T }),
    },
  }
}
