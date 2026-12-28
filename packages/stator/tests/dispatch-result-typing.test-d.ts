import type { DispatchError, DispatchResult, Refusal, RefusalIssue } from '../src/client/index.ts'

/**
 * Type-level contract for `DispatchResult` (checked by `tsc` over the test
 * tree; the assertions are compile-time). It is a union on `ok`: a failure
 * always carries its `error`, and a success never does. Within a success it
 * is a union on `committed`: a `refusal` exists only with `ok: true` and
 * `committed: false`.
 */

declare const result: DispatchResult

if (!result.ok) {
  // Narrowed to the failure arm: `error` is present, no `!` or re-check.
  const error: DispatchError = result.error
  const committed: false = result.committed
  const patchCount: 0 = result.patchCount
  void [error, committed, patchCount]
  const noRefusal: undefined = result.refusal
  void noRefusal
} else {
  const none: undefined = result.error
  const committed: boolean = result.committed
  void [none, committed]
  if (result.committed) {
    const noRefusal: undefined = result.refusal
    void noRefusal
  } else {
    // The one place a refusal can be: answered, not committed.
    const refusal: Refusal | undefined = result.refusal
    const code: string | undefined = result.refusal?.code
    const issues: RefusalIssue[] | undefined = result.refusal?.issues
    void [refusal, code, issues]
  }
}

// The island branch order reads the same: the last branch has the refusal.
if (!result.ok) void result.error.phase
else if (result.committed) void result.patchCount
else void result.refusal?.message

// Un-narrowed reads and destructuring still work, as they did on the interface.
const { ok, committed, patchCount, error, refusal } = result
const maybe: DispatchError | undefined = error
const maybeRefusal: Refusal | undefined = refusal
const anyCommitted: boolean = committed
void [ok, committed, patchCount, maybe, maybeRefusal, anyCommitted]

// A refusal's code can be narrowed by a vocabulary parameter.
declare const typed: DispatchResult<'full' | 'duplicate'>
if (typed.ok && !typed.committed && typed.refusal) {
  const code: 'full' | 'duplicate' = typed.refusal.code
  // @ts-expect-error not in the vocabulary
  const wrong: 'duplicat' = typed.refusal.code
  void [code, wrong]
}

// A success built from a plain boolean `committed` still assigns: each value
// of the boolean matches one success arm.
declare const didCommit: boolean
const fromBoolean: DispatchResult = { ok: true, committed: didCommit, patchCount: 0 }
void fromBoolean

const success: DispatchResult = { ok: true, committed: true, patchCount: 2 }
const failure: DispatchResult = {
  ok: false,
  committed: false,
  patchCount: 0,
  error: { phase: 'network' },
}
void [success, failure]

// @ts-expect-error a failure must carry its error
const missingError: DispatchResult = { ok: false, committed: false, patchCount: 0 }
const errorOnSuccess: DispatchResult = {
  ok: true,
  committed: true,
  patchCount: 0,
  // @ts-expect-error a success cannot carry an error
  error: { phase: 'http' },
}
// @ts-expect-error a failure never committed
const committedFailure: DispatchResult = {
  ok: false,
  committed: true,
  patchCount: 0,
  error: { phase: 'http' },
}
const refusedSuccess: DispatchResult = {
  ok: true,
  committed: false,
  patchCount: 0,
  refusal: { source: 'guard', code: 'full', issues: [{ path: ['seats'], message: 'Too many.' }] },
}
const full: Refusal = { source: 'guard', code: 'full' }
// @ts-expect-error a committed event carries no refusal
const refusedCommitted: DispatchResult = {
  ok: true,
  committed: true,
  patchCount: 0,
  refusal: full,
}
// @ts-expect-error a failure carries an error, never a refusal
const refusedFailure: DispatchResult = {
  ok: false,
  committed: false,
  patchCount: 0,
  error: { phase: 'http', status: 422 },
  refusal: full,
}
void [
  missingError,
  errorOnSuccess,
  committedFailure,
  refusedSuccess,
  refusedCommitted,
  refusedFailure,
]
