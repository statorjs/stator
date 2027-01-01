import { type Entry, note } from './audit.ts'
import { sql, transaction } from './db.ts'
import { verifyPassword } from './passwords.ts'

export type Role = 'admin' | 'viewer'

/** What the app knows about a signed-in person. Nothing here is a secret. */
export type StaffMember = { id: number; email: string; name: string; org: string; role: Role }

type StaffRow = StaffMember & { pass_salt: string; pass_hash: string }

/** The staff member these credentials belong to, or `undefined` for a wrong
 *  password, an unknown email or a suspended account. They take the same time. */
export async function authenticate(email: string, password: string): Promise<StaffMember | undefined> {
  const [row] = await sql<StaffRow>`
    select id, email, name, org, role, pass_salt, pass_hash
    from staff where email = ${email.trim().toLowerCase()} and not suspended`
  const ok = await verifyPassword(password, row && { salt: row.pass_salt, hash: row.pass_hash })
  if (!ok || !row) return undefined
  return { id: row.id, email: row.email, name: row.name, org: row.org, role: row.role }
}

/** Record a sign-in in the organisation's log. */
export function noteSignIn(person: StaffMember): Promise<Entry> {
  return transaction((tx) => note(tx, person.org, person.id, 'signed in'))
}

/** One person in an organisation, as its machine holds them. */
export type Member = { id: number; name: string; role: Role; suspended: boolean }

/** Everyone in one organisation. */
export function orgMembers(org: string): Promise<Member[]> {
  return sql<Member>`select id, name, role, suspended from staff where org = ${org} order by id`
}

export type SuspendResult = { ok: true; entry: Entry } | { ok: false }

/**
 * Suspend one person, for an admin of the same organisation.
 *
 * The update names the organisation for the target and for the admin, and
 * asks the table, not the session, whether `by` is an admin today. A row
 * comes back only when all of it held. The audit row is written in the same
 * transaction, so there is never a suspension with no record of who did it.
 */
export function suspendMember(org: string, by: number, id: number): Promise<SuspendResult> {
  return transaction(async (tx) => {
    const { rows } = await tx.sql<{ name: string }>`
      update staff set suspended = true
      where id = ${id} and org = ${org} and not suspended
        and exists (
          select 1 from staff
          where id = ${by} and org = ${org} and role = 'admin' and not suspended
        )
      returning name`
    if (!rows[0]) return { ok: false }
    return { ok: true, entry: await note(tx, org, by, `suspended ${rows[0].name}`) }
  })
}
