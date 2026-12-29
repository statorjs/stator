import { sql } from './db.ts'
import { verifyPassword } from './passwords.ts'

export type Role = 'admin' | 'viewer'

/** What the app knows about a signed-in person. Nothing here is a secret. */
export type StaffMember = { id: number; email: string; name: string; org: string; role: Role }

type StaffRow = StaffMember & { pass_salt: string; pass_hash: string }

/** The staff member these credentials belong to, or `undefined` for a wrong
 *  password or an unknown email. The two take the same time. */
export async function authenticate(email: string, password: string): Promise<StaffMember | undefined> {
  const [row] = await sql<StaffRow>`
    select id, email, name, org, role, pass_salt, pass_hash
    from staff where email = ${email.trim().toLowerCase()}`
  const ok = await verifyPassword(password, row && { salt: row.pass_salt, hash: row.pass_hash })
  if (!ok || !row) return undefined
  return { id: row.id, email: row.email, name: row.name, org: row.org, role: row.role }
}
