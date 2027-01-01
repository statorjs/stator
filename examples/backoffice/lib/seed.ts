import type { PGlite } from '@electric-sql/pglite'
import { hashPassword } from './passwords.ts'

/**
 * First-run data: two organisations, the people who can sign in to each, and
 * enough customers that search, sort and pagination have something to do. It
 * runs when the tables are empty and never again, so edits made in the app
 * are kept.
 */

/** The password every seeded account shares. A demo value, printed on the
 *  sign-in page. */
export const DEMO_PASSWORD = 'backoffice'

const STAFF = [
  { email: 'admin@example.test', name: 'Ada Admin', org: 'northwind', role: 'admin' },
  { email: 'viewer@example.test', name: 'Vic Viewer', org: 'northwind', role: 'viewer' },
  { email: 'mia@example.test', name: 'Mia Viewer', org: 'northwind', role: 'viewer' },
  { email: 'admin@umbra.test', name: 'Uma Admin', org: 'umbra', role: 'admin' },
] as const

/** How many customers each organisation starts with. */
const ORGS = [
  { org: 'northwind', customers: 240 },
  { org: 'umbra', customers: 36 },
] as const

const FIRST = ['Ada', 'Grace', 'Alan', 'Edsger', 'Barbara', 'Donald', 'Margaret', 'Ken', 'Radia', 'Linus', 'Frances', 'Dennis']
const LAST = ['Lovelace', 'Hopper', 'Turing', 'Dijkstra', 'Liskov', 'Knuth', 'Hamilton', 'Thompson', 'Perlman', 'Torvalds', 'Allen', 'Ritchie']
const COMPANY = ['Northwind', 'Lumen', 'Harbor', 'Quill', 'Juniper', 'Atlas', 'Fable', 'Copper', 'Tidewater', 'Basalt']
const PLANS = ['free', 'team', 'business'] as const

export async function seed(db: PGlite): Promise<void> {
  const [staff] = (await db.sql<{ n: number }>`select count(*)::int as n from staff`).rows
  if (staff?.n === 0) {
    const { salt, hash } = await hashPassword(DEMO_PASSWORD)
    for (const person of STAFF) {
      await db.sql`
        insert into staff (email, name, org, role, pass_salt, pass_hash)
        values (${person.email}, ${person.name}, ${person.org}, ${person.role}, ${salt}, ${hash})`
    }
  }

  const [customers] = (await db.sql<{ n: number }>`select count(*)::int as n from customers`).rows
  if (customers?.n !== 0) return
  await db.transaction(async (tx) => {
    for (const { org, customers: count } of ORGS) {
      for (let i = 0; i < count; i++) {
        // Fixed arithmetic, not a random source, so every fresh database has
        // the same rows and a test can name one.
        const first = FIRST[i % FIRST.length]!
        const last = LAST[(i * 7 + 3) % LAST.length]!
        const company = COMPANY[(i * 3) % COMPANY.length]!
        const plan = PLANS[i % 5 === 0 ? 2 : i % 2]!
        const seats = plan === 'free' ? 1 : 2 + ((i * 13) % (plan === 'team' ? 20 : 180))
        // An email is unique across the table, so the second organisation's
        // carry its name.
        const domain = org === 'northwind' ? `${company}.example` : `${company}.${org}.example`
        const email = `${first}.${last}.${i + 1}@${domain}`.toLowerCase()
        await tx.sql`
          insert into customers (org, name, email, plan, seats, active, created_at)
          values (
            ${org}, ${`${first} ${last}`}, ${email}, ${plan}, ${seats}, ${i % 9 !== 0},
            now() - make_interval(days => ${count - i})
          )`
      }
    }
  })
}
