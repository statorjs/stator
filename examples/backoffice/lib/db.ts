import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { PGlite, type Transaction } from '@electric-sql/pglite'
import { seed } from './seed.ts'

/**
 * The one place this app opens its database. Everything else imports `sql`
 * and writes queries as tagged templates: a value in `${}` is sent as a bound
 * parameter, never spliced into the text.
 *
 * The database is PGlite, Postgres compiled to run inside this process, so
 * the example needs no server and no Docker. Its files live in `.data/pg`.
 * Every call is async, as it is with a Postgres server over a socket, and the
 * rest of the app is written for that.
 */

const SCHEMA = `
  create table if not exists staff (
    id serial primary key,
    email text not null unique,
    name text not null,
    org text not null,
    role text not null check (role in ('admin', 'viewer')),
    suspended boolean not null default false,
    pass_salt text not null,
    pass_hash text not null
  );
  alter table staff add column if not exists suspended boolean not null default false;
  create table if not exists customers (
    id serial primary key,
    org text not null,
    name text not null,
    email text not null unique,
    plan text not null check (plan in ('free', 'team', 'business')),
    seats integer not null check (seats between 1 and 500),
    active boolean not null default true,
    created_at timestamptz not null default now()
  );
  alter table customers add column if not exists version integer not null default 1;
  create index if not exists customers_org_idx on customers (org);
  create table if not exists audit (
    id serial primary key,
    org text not null,
    actor integer not null references staff (id),
    who text not null,
    what text not null,
    at timestamptz not null default now()
  );
  create index if not exists audit_org_idx on audit (org, id desc);
`

let opened: Promise<PGlite> | undefined

/** The database, opened and migrated on first use. `BACKOFFICE_DB` names the
 *  data directory, and `memory://` keeps it in memory, which the tests use. */
export function database(): Promise<PGlite> {
  // A failed open is not kept, so the next query tries again.
  opened ??= open().catch((error) => {
    opened = undefined
    throw error
  })
  return opened
}

async function open(): Promise<PGlite> {
  const location = process.env.BACKOFFICE_DB ?? './.data/pg'
  // PGlite creates its data directory, but not the directories above it.
  if (!location.includes('://')) mkdirSync(dirname(location), { recursive: true })
  const db = await PGlite.create(location)
  await db.exec(SCHEMA)
  await seed(db)
  return db
}

/** Run a query and get its rows: ``await sql<Customer>`select … where id = ${id}` ``. */
export async function sql<Row>(strings: TemplateStringsArray, ...values: unknown[]): Promise<Row[]> {
  const db = await database()
  return (await db.sql<Row>(strings, ...values)).rows
}

/** Run several queries as one: every one of them is kept, or none is. */
export async function transaction<T>(run: (tx: Transaction) => Promise<T>): Promise<T> {
  const db = await database()
  return db.transaction(run)
}

export type { Transaction }

/** Close the database and forget it, so the next query opens a fresh one. */
export async function closeDatabase(): Promise<void> {
  const db = await opened
  opened = undefined
  await db?.close()
}

// The parts of a query that are not values. `identifier` quotes a column or
// table name, and `fragment` is a piece of SQL built somewhere else, with its
// own bound values.
export { identifier, sql as fragment } from '@electric-sql/pglite/template'

/** Postgres's code for a unique constraint the write would break. */
export const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505'
