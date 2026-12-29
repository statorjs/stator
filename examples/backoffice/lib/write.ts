import type { Customer, WriteResult } from './customers.ts'

const EMAIL_TAKEN = 'Another customer already has that email.'
const GONE = 'That customer no longer exists. Someone else may have deleted it.'
const UNREACHABLE = 'The database could not be reached, so nothing was saved. Try again.'

type Refusal = { code: string; message?: string; issues?: { path: string[]; message: string }[] }

/**
 * Run a write and say what the form should be told if it did not work. A
 * taken email is an issue on the email field, so it is shown there. A row
 * that has gone, and a database that cannot be reached, are about the whole
 * form. A throw from the driver is a failure the form shows, not a crash.
 */
export async function attempt(
  write: () => Promise<WriteResult>,
): Promise<{ saved: { id: number; name: string }; row?: Customer } | { refusal: Refusal }> {
  try {
    const result = await write()
    if (result.ok) return { saved: { id: result.id, name: result.name }, row: result.row }
    return result.reason === 'email-taken'
      ? { refusal: { code: 'email-taken', issues: [{ path: ['email'], message: EMAIL_TAKEN }] } }
      : { refusal: { code: 'gone', message: GONE } }
  } catch {
    return { refusal: { code: 'unreachable', message: UNREACHABLE } }
  }
}
