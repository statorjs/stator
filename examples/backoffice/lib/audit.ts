import { sql, type Transaction } from './db.ts'

/**
 * The `audit` table: what was done in an organisation, and by whom. A row is
 * written in the same transaction as the change it records, so there is
 * never a change with no record of who made it, and never a record of a
 * change the database did not keep. The organisation's log machine holds a
 * copy of the newest rows for pages to read.
 */

export type Entry = { id: number; at: number; who: string; what: string }

/** How many entries the log page shows. */
export const LOG_SIZE = 200

type Row = { id: number; at: Date; who: string; what: string }
const entryOf = (row: Row): Entry => ({ ...row, at: row.at.getTime() })

/** The newest entries of one organisation, newest first. */
export async function recentAudit(org: string): Promise<Entry[]> {
  const rows = await sql<Row>`
    select id, at, who, what from audit where org = ${org} order by id desc limit ${LOG_SIZE}`
  return rows.map(entryOf)
}

/**
 * Record what one person did, inside the transaction that did it. The name
 * is read from the staff row, and the row has to be in this organisation.
 */
export async function note(
  tx: Transaction,
  org: string,
  actor: number,
  what: string,
): Promise<Entry> {
  const { rows } = await tx.sql<Row>`
    insert into audit (org, actor, who, what)
    select ${org}, id, name, ${what} from staff where id = ${actor} and org = ${org}
    returning id, at, who, what`
  if (!rows[0]) throw new Error(`audit: staff ${actor} is not in ${org}`)
  return entryOf(rows[0])
}
