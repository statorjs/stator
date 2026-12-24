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
- `machines/staff.ts` is who the session is. `machines/editor.ts` says whether this person may write and remembers the last write for the list page.
- `routes/index.stator` is the list. The search, the order and the page are all in the URL, and the query runs in a `defer`.
- `templates/customer-row.stator` is one row of the list, with its actions. They post to `routes/customers/seats.ts` and `active.ts`.
- `routes/customers/new.stator` and `routes/customers/[id].stator` are the form pages, around `templates/customer-form.stator`. The form posts to `routes/customers/create.ts`, `update.ts` and `delete.ts`.
- `middleware.ts` sends anyone who is not signed in to `/login`.

## How a write happens

The customer form posts to a command route and carries `data-stator-enhance`, so the page sends it and stays put. The route answers in three steps, and a no at any of them comes back to the form in one response.

1. **The schema checks the form.** A form posts text, so the route's `body` names the fields to read as a number or a yes or no with `formBody`, and the customer schema checks the result. A field that fails is refused with a message under that field before the handler runs.
2. **A guard decides.** The handler asks `EditorMachine` with `CHANGE`, and its guard answers from what the session already knows, which is the role in `StaffMachine`. A viewer is refused with a reason and nothing is written.
3. **The route writes.** The handler awaits the query. An email another customer already has is found here, by the table's unique index, and is returned as an issue on the email field. When the write works the route records it with `WROTE` and sends the page to the list, which says what was saved.

The form pages hold no live connection and run no script of their own. With JavaScript off a save still works, since the form is a plain post that is answered with a redirect. A refusal is not shown in that case.

## Actions on a row

An admin can add or remove a seat, and pause or resume a customer, from the list. Each action is a small form in the row, posted to its own route with `data-stator-enhance`. The route takes the same three steps as a save and then answers `reload`, so the page is loaded again with the same search, order and page number.

- The form that was sent carries `data-stator-pending` until its answer arrives, so a row shows its own wait and the rest of the table stays in use.
- A refusal is shown in the row. Pausing a customer someone else has just deleted says so there.
- The seat buttons are two submit buttons in one form. A submit button sends its own name and value, so the route reads which was pressed from the `by` field.

The row is a component that takes a customer as a prop. It reads no machine, because nothing about a row outlives the request that changed it.

## Where data lives

No customer is ever held in a machine. The list page queries for the rows it shows on each request, and the edit page reads its one row to fill the form. The machines hold only what belongs to the session: who signed in, and what the last write was.

Nothing here is a keyed collection either. A collection is for records every visitor shares and watches change. A page of search results belongs to one request.

## What this example is and is not

It is a working admin, and its tests cover the data modules, both machines and the whole flow over HTTP. It is also an app Stator's features are tested against, so some of what it does by hand is expected to get shorter. The place to watch is the list: an action loads the whole page again to change one cell.

For a real deployment you would add rate limiting on sign-in, a way to manage staff accounts, and a database with backups.

## Learn more

- Docs: https://docs.statorjs.dev
- [Where data lives](https://docs.statorjs.dev/recipes/where-data-lives/)
- [Fetching data: defer vs a machine](https://docs.statorjs.dev/recipes/defer-vs-machine/)
- [Forms and inputs](https://docs.statorjs.dev/guides/forms-and-inputs/)
