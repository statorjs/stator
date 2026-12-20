# Back office — a customer admin on Postgres

A signed-in admin over a `customers` table: search, sort, pages, and create, edit and delete behind a role check. The database is real Postgres, reached through an async driver, with every query written as a SQL tagged template and no ORM.

```sh
pnpm install
pnpm dev        # dev server with live reload and the wire inspector
pnpm test       # the data modules, the machines and the app over HTTP, no browser
pnpm check      # compile every .stator file and typecheck the app
```

Sign in as `admin@example.test` or `viewer@example.test`. Both use the password `backoffice`. The admin can change customers and the viewer can only look.

## No database to install

The database is [PGlite](https://pglite.dev), Postgres compiled to run inside the Node process. It creates its tables and 240 seeded customers on first use and keeps its files in `.data/pg`. Delete that directory to start over.

To use a Postgres server instead, change `lib/db.ts` and nothing else. The [`postgres`](https://github.com/porsager/postgres) package has the same tagged-template style, so `sql` becomes its `sql`, `fragment` becomes a nested `sql` call, and `identifier` becomes `sql(name)`. The queries in `lib/customers.ts` and `lib/staff.ts` stay as they are.

## Where things are

- `lib/db.ts` opens the database and exports `sql`. `lib/customers.ts` and `lib/staff.ts` hold every query against their table, so pages and machines never write SQL.
- `machines/staff.ts` is who the session is. `machines/editor.ts` is the one write a session has in flight.
- `routes/index.stator` is the list. The search, the order and the page are all in the URL, and the query runs in a `defer`.
- `routes/customers/new.stator` and `routes/customers/[id].stator` are the form pages, around the `templates/customer-form.stator` island.
- `middleware.ts` sends anyone who is not signed in to `/login`.

## How a write happens

Every change to a customer goes through `EditorMachine`, in three steps.

1. **A guard decides.** `CREATE`, `UPDATE` and `DELETE` each ask whether this person may edit. A guard is synchronous, so it uses what the session already knows, which is the role in `StaffMachine`. A viewer is refused with a reason and nothing is written.
2. **An effect writes.** The transition moves to `saving` and its effect runs the query after the event has been answered.
3. **A completion reports.** The effect returns `WROTE` or `FAILED`, and the machine keeps that outcome. An email another customer already has is found here, by the table's unique index, because no guard could have known.

The form pages are `live` so the outcome reaches the page when it lands. The form shows a database-found problem under its field and goes back to the list after a write that worked.

## Where data lives

No customer is ever held in a machine. The list page queries for the rows it shows on each request, and the edit page reads its one row to fill the form. The machines hold only what the session is doing: who signed in, and what the last write came to.

Nothing here is a keyed collection either. A collection is for records every visitor shares and watches change. A page of search results belongs to one request.

## What this example is and is not

It is a working admin, and its tests cover the data modules, both machines and the whole flow over HTTP. It is also the app Stator's forms and per-record machines are being designed against, so some of what it does by hand is expected to get shorter. The form island, the hidden element that carries a write's outcome to it, and the one-write-per-session limit are the three places to watch.

For a real deployment you would add rate limiting on sign-in, a way to manage staff accounts, and a database with backups.

## Learn more

- Docs: https://docs.statorjs.dev
- [Where data lives](https://docs.statorjs.dev/recipes/where-data-lives/)
- [Fetching data: defer vs a machine](https://docs.statorjs.dev/recipes/defer-vs-machine/)
- [Async effects](https://docs.statorjs.dev/guides/effects/)
