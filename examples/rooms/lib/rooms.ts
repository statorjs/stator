import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { SessionRef } from '@statorjs/stator/machine'

/** What a room must still hold after a deploy. */
export type RoomRecord = {
  title: string
  closed: boolean
  /** The visitor who made the room. */
  host: SessionRef | null
  options: string[]
  /** Each visitor who gave a name, by the reference of their session. */
  people: Record<string, { seat: number; name: string }>
  /** Each visitor's one vote: the option they chose. */
  votes: Record<string, string>
}

// A STAND-IN FOR A DATABASE TABLE: one JSON file, read and written whole,
// one change at a time. A real app replaces the bodies of the three exported
// functions with queries and changes nothing else.
const FILE = process.env.ROOMS_FILE ?? '.data/rooms.json'
type Table = Record<string, RoomRecord>

async function readTable(): Promise<Table> {
  try {
    return JSON.parse(await readFile(FILE, 'utf8'))
  } catch {
    return {}
  }
}

let last: Promise<unknown> = Promise.resolve()
/** Read the table, change it and write it back, after the change before it. */
function change<T>(fn: (table: Table) => T): Promise<T> {
  const next = last.then(async () => {
    const table = await readTable()
    const result = fn(table)
    await mkdir(dirname(FILE), { recursive: true })
    await writeFile(`${FILE}.tmp`, JSON.stringify(table))
    await rename(`${FILE}.tmp`, FILE)
    return result
  })
  last = next.catch(() => {})
  return next
}

export function createRoom(title: string): Promise<string> {
  return change((table) => {
    // The link is all a visitor needs, so the id must be unguessable.
    const id = randomBytes(16).toString('hex')
    table[id] = { title, closed: false, host: null, options: [], people: {}, votes: {} }
    return id
  })
}

export async function findRoom(id: string): Promise<RoomRecord | undefined> {
  return (await readTable())[id]
}

export function saveRoom(id: string, record: RoomRecord): Promise<void> {
  return change((table) => {
    if (table[id]) table[id] = record
  })
}
