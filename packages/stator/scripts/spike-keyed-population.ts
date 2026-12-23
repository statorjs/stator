/**
 * Spike: how many instances of a keyed machine are alive at once, and what
 * they hold in memory. A model, not a measurement: instances alive is the
 * rate they are created at times how long each one is kept. The bytes come
 * from `spike-keyed-machines.ts` (a stored snapshot, and one with an armed
 * `after` timer).
 *
 *   node --import @statorjs/stator/register scripts/spike-keyed-population.ts
 */
const STORED = 700
const WITH_TIMER = 1400

type Scenario = {
  name: string
  perMinute: number
  keptSeconds: number
  cap?: number
  bytes: number
  note: string
}

const MIN = 60
const HOUR = 3600
const DAY = 86_400

const scenarios: Scenario[] = [
  ...[1, 60, 600].flatMap((perMinute) => [
    {
      name: 'provisioning, released when done',
      perMinute,
      keptSeconds: 30,
      bytes: WITH_TIMER,
      note: '30 s flow',
    },
    {
      name: 'provisioning, kept 10 min after',
      perMinute,
      keptSeconds: 30 + 10 * MIN,
      bytes: WITH_TIMER,
      note: 'no final state, idle limit only',
    },
  ]),
  ...[10, 1000, 10_000].map((perDay) => ({
    name: 'payment onboarding, released when approved',
    perMinute: perDay / (24 * 60),
    keptSeconds: 3 * DAY,
    bytes: STORED,
    note: `${perDay} new accounts a day, 3 days each`,
  })),
  ...[10_000, 100_000, 1_000_000].map((accounts) => ({
    name: 'payment onboarding, never released',
    perMinute: Number.POSITIVE_INFINITY,
    keptSeconds: Number.POSITIVE_INFINITY,
    cap: accounts,
    bytes: STORED,
    note: `${accounts} accounts, one instance each forever`,
  })),
  ...[1000, 100_000, 1_000_000].map((daily) => ({
    name: 'one per user, keyed by a claim',
    perMinute: daily / (16 * 60),
    keptSeconds: HOUR,
    cap: daily,
    bytes: STORED,
    note: `${daily} users a day over 16 h, idle limit 1 h`,
  })),
  ...[10, 100, 1000].map((views) => ({
    name: 'a list page whose read creates',
    perMinute: views * 20,
    keptSeconds: 10 * MIN,
    cap: 1_000_000,
    bytes: STORED,
    note: `${views} page views a minute, 20 rows, idle limit 10 min`,
  })),
  ...[100, 1000].map((perSecond) => ({
    name: 'a client walking keys',
    perMinute: perSecond * 60,
    keptSeconds: 10 * MIN,
    bytes: STORED,
    note: `${perSecond} requests a second, idle limit 10 min`,
  })),
]

const size = (bytes: number) =>
  bytes >= 1e9
    ? `${(bytes / 1e9).toFixed(1)} GB`
    : bytes >= 1e6
      ? `${(bytes / 1e6).toFixed(1)} MB`
      : `${Math.ceil(bytes / 1e3)} KB`

for (const s of scenarios) {
  const steady = (s.perMinute / 60) * s.keptSeconds
  const alive = Math.round(
    Math.min(
      Number.isFinite(steady) ? steady : Number.POSITIVE_INFINITY,
      s.cap ?? Number.POSITIVE_INFINITY,
    ),
  )
  console.log(
    [
      s.name.padEnd(44),
      String(alive).padStart(9),
      size(alive * s.bytes).padStart(9),
      `  ${s.note}`,
    ].join(' '),
  )
}
