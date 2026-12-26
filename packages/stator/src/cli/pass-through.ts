import { type ParseArgsConfig, parseArgs } from 'node:util'

/**
 * What follows the command on the command line, for a command that hands its
 * arguments to another program: every flag and positional in the order given,
 * less the options that are Stator's own. `stator test --test-only a.test.ts`
 * gives `['--test-only', 'a.test.ts']`.
 *
 * A flag Stator does not know is taken as written and its value is not
 * guessed at, so `--name value` comes through as two arguments, as typed.
 */
export function passThroughArgs(
  argv: readonly string[],
  own: NonNullable<ParseArgsConfig['options']>,
): string[] {
  const { tokens } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: false,
    tokens: true,
    options: own,
  })
  const out: string[] = []
  let afterCommand = false
  for (const token of tokens) {
    if (token.kind === 'positional') {
      if (afterCommand) out.push(token.value)
      afterCommand = true
    } else if (token.kind === 'option-terminator') {
      if (afterCommand) out.push('--')
    } else if (afterCommand && !Object.hasOwn(own, token.name)) {
      out.push(token.inlineValue ? `${token.rawName}=${token.value}` : token.rawName)
    }
  }
  return out
}
