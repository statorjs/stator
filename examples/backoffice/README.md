# Back office — a customer admin on Postgres

A signed-in admin over a `customers` table, for more than one organisation: search, sort, pages, and create, edit and delete behind a role check. Everyone in an organisation looks at one live list of its customers. The database is real Postgres, reached through an async driver, with every query written as a SQL tagged template and no ORM.

```sh
pnpm install
pnpm dev        # dev server with live reload and the wire inspector
pnpm test       # the data modules, the machines and the app over HTTP, no browser
pnpm check      # compile every .stator file and typecheck the app
```

Sign in as `admin@example.test` or `viewer@example.test`, who work at Northwind, or as `admin@umbra.test`, who works at Umbra. Every account uses the password `backoffice`. An admin can change their organisation's customers and a viewer can only look. Open the list as two people from Northwind to see one's change arrive on the other's page.

## No database to install

The database is [PGlite](https://pglite.dev), Postgres compiled to run inside the Node process. It creates its tables and the seeded customers of two organisations on first use and keeps its files in `.data/pg`. Delete that directory to start over.

To use a Postgres server instead, change `lib/db.ts` and nothing else. The [`postgres`](https://github.com/porsager/postgres) package has the same tagged-template style, so `sql` becomes its `sql`, `fragment` becomes a nested `sql` call, and `identifier` becomes `sql(name)`. The queries in `lib/customers.ts` and `lib/staff.ts` stay as they are.

## Where things are

- `lib/db.ts` opens the database and exports `sql`. `lib/customers.ts` and `lib/staff.ts` hold every query against their table, so pages and machines never write SQL. Every customer query names an organisation.
- `machines/org-customers.ts` is one organisation's customers, with an instance per organisation. It says who may reach it, loads its rows when it starts, and takes the row actions as events.
- `machines/staff.ts` is who the session is. `machines/editor.ts` says whether this person may write through a form and remembers the last write for the list page.
- `routes/index.stator` is the list. The search, the order and the page are in the URL, and the rows are read from the organisation's machine.
- `templates/customer-row.stator` is one row of the list, with its actions.
- `routes/customers/new.stator` and `routes/customers/[id].stator` are the form pages, around `templates/customer-form.stator`. The form posts to `routes/customers/create.ts`, `update.ts` and `delete.ts`.
- `middleware.ts` sends anyone who is not signed in to `/login`.

## How a write happens

The customer form posts to a command route and carries `data-stator-enhance`, so the page sends it and stays put. The route answers in three steps, and a no at any of them comes back to the form in one response.

1. **The schema checks the form.** A form posts text, so the route's `body` names the fields to read as a number or a yes or no with `formBody`, and the customer schema checks the result. A field that fails is refused with a message under that field before the handler runs.
2. **A guard decides.** The handler asks `EditorMachine` with `CHANGE`, and its guard answers from the session's claims, which hold the role. A viewer is refused with a reason and nothing is written.
3. **The route writes.** The handler awaits the query. An email another customer already has is found here, by the table's unique index, and is returned as an issue on the email field. When the write works the route tells the organisation's list, with `SAVED` or `REMOVED`, records it with `WROTE`, and sends the page to the list, which says what was saved.

The form pages hold no live connection and run no script of their own. With JavaScript off a save still works, since the form is a plain post that is answered with a redirect. A refusal is not shown in that case.

## One list for an organisation

`OrgCustomers` is a shared machine with a key, so there is one instance for each organisation: `OrgCustomers.at('northwind')` and `OrgCustomers.at('umbra')`. The list page names the instance for the organisation in the session's claims.

```ts
key: OrgId,
access: (claims: StaffClaims | undefined, key: string) => claims?.org === key,
```

That one line is the whole of who may see an organisation's customers. It is asked for the page, for its live connection and for every event, so no query, route or template repeats the check. The page asks `Stator.request.canReach(customers)` before it reads, which the types require.

An instance starts when the first person in its organisation opens the list, and reads its rows in an entry effect, which is handed the organisation as `meta.key`. Until they arrive the page says it is loading, and the live connection fills the table in.

## Actions on a row

An admin can add or remove a seat, and pause or resume a customer, from the list. Each button sends an event straight to the organisation's machine:

```astro
on:click={() => customers.send({ type: 'SEATS', id, by: 1 })}
```

- **The guard is the security, and the button is not.** A viewer's page draws no buttons, and a viewer can still post the event by hand: `access` lets everyone in the organisation reach the list, and an event is open to everyone it lets in. The guard reads who sent it and refuses a viewer there, with the reason. Without that guard a viewer could change any row.
- **One cell is patched.** The page that pressed is sent the seat count and nothing else. A row is an entry of the list, so each cell is a read of that customer.
- **Everyone looking is in step.** Another person with the list open gets the same patch. If their list is ordered by seats, the row also moves to its new place, and a page that does not show that customer is sent nothing.
- **The write follows the change.** The machine changes its copy of the row and an effect writes the table. A write that fails reads the rows again.
- **Another organisation cannot be named.** A page's events go only to the instance that page rendered, so an event that names another organisation's list is refused.

## Where data lives

The table is the record. `OrgCustomers` holds a copy of one organisation's rows for as long as the process runs, because a list that several people watch and change is state they share. The search, the order and the page number are applied to that copy for each page, so a page of results costs no query.

Every write therefore has two halves: the table and the copy. A row action does both from one event. A form save writes the table in its route and then tells the machine. Nothing checks that every write does, so a write that went round the machine would leave the list stale until the process restarts.

This suits a list small enough to hold: a few thousand rows is comfortable. A table of millions is queried a page at a time, as this example did before it had organisations, and is not copied into a machine.

## What this example is and is not

It is a working admin, and its tests cover the data modules, both machines and the whole flow over HTTP. It is also an app Stator's features are tested against, so some of what it does by hand is expected to get shorter. The place to watch is the organisation's machine: it holds its rows until the process restarts, and its first reader waits for them to load.

For a real deployment you would add rate limiting on sign-in, a way to manage staff accounts, and a database with backups.

## Learn more

- Docs: https://docs.statorjs.dev
- [Where data lives](https://docs.statorjs.dev/recipes/where-data-lives/)
- [Fetching data: defer vs a machine](https://docs.statorjs.dev/recipes/defer-vs-machine/)
- [Forms and inputs](https://docs.statorjs.dev/guides/forms-and-inputs/)
