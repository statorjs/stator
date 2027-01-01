# Back office — a customer admin on Postgres

A signed-in admin over a `customers` table, for more than one organisation: search, sort, pages, and create, edit and delete behind a role check. Everyone in an organisation looks at one live list of its customers. The database is real Postgres, reached through an async driver, with every query written as a SQL tagged template and no ORM.

```sh
pnpm install
pnpm dev        # dev server with live reload and the wire inspector
pnpm test       # the data modules, the machines and the app over HTTP, no browser
pnpm check      # compile every .stator file and typecheck the app
```

Sign in as `admin@example.test`, `viewer@example.test` or `mia@example.test`, who work at Northwind, or as `admin@umbra.test`, who works at Umbra. Every account uses the password `backoffice`. An admin can change their organisation's customers and a viewer can only look. Open the list as two people from Northwind to see one's change arrive on the other's page. Suspend Mia from the Staff page while she is signed in elsewhere, and her page goes to the sign-in form.

## No database to install

The database is [PGlite](https://pglite.dev), Postgres compiled to run inside the Node process. It creates its tables and the seeded customers of two organisations on first use and keeps its files in `.data/pg`. Delete that directory to start over.

To use a Postgres server instead, change `lib/db.ts` and nothing else. The [`postgres`](https://github.com/porsager/postgres) package has the same tagged-template style, so `sql` becomes its `sql`, `fragment` becomes a nested `sql` call, and `identifier` becomes `sql(name)`. The queries in `lib/customers.ts` and `lib/staff.ts` stay as they are.

## Where things are

- `lib/db.ts` opens the database and exports `sql`. `lib/customers.ts` and `lib/staff.ts` hold every query against their table, so pages and machines never write SQL. Every customer query names an organisation.
- `machines/org-customers.ts` is one organisation's customers, with an instance per organisation. It says who may reach it, loads its rows, and takes every change to a customer as an event. Nothing else writes the table.
- `machines/staff.ts` is who the session is.
- `machines/org-staff.ts` is the people in one organisation, and how an admin suspends one of them. `flows/office.ts` ends the suspended person's sessions once the database has answered.
- `lib/audit.ts` is the audit table, and `machines/org-audit.ts` is the copy of its newest rows that the Log page reads.
- `routes/index.stator` is the list. The search, the order and the page are in the URL, and the rows are read from the organisation's machine.
- `templates/customer-row.stator` is one row of the list, with its actions.
- `routes/customers/new.stator` and `routes/customers/[id].stator` are the form pages, around `templates/customer-form.stator`.
- `middleware.ts` sends anyone who is not signed in to `/login`.

## How a form is saved

The customer form sends an event to the organisation's machine, and so does the delete form:

```astro
<form on:submit={customer ? customers.submit('SAVE', { id }) : customers.submit('CREATE')}>
```

The answer comes in two parts, because only the database knows whether an email is already taken.

1. **The machine answers the submit.** The event's schema checks the fields, and a field that fails is shown under that field. The guard reads who sent the event, and a viewer is refused with the reason. A form that passes both is taken, and the page shows "Saving…".
2. **The database answers after.** The transition's effect awaits the write and sends the machine what came of it. A taken email is shown under the email field, with everything still typed. A write that worked updates the list for everyone looking and sends the page that submitted the form back to the list, which says what was saved.

```ts
WROTE: { do: (ctx, ev) => { /* update the row */ }, navigate: '/' },
```

`navigate` moves only the page whose form led to that transition. Someone else with the list open sees the row change and stays where they are.

The machine keeps each person's form in progress and their last write under their staff id, which it reads from who sent the event. No form carries an id for whose it is, so a browser cannot claim to be someone else.

The form pages are live, since the database's answer arrives after the submit was answered. A form here needs the page's script: with JavaScript off it does not save. A form that must work without script posts to a route, as the sign-in form does.

## One list for an organisation

`OrgCustomers` is a shared machine with a key, so there is one instance for each organisation: `OrgCustomers.at('northwind')` and `OrgCustomers.at('umbra')`. The list page names the instance for the organisation in the session's claims.

```ts
key: OrgId,
access: (claims: StaffClaims | undefined, key: string) => claims?.org === key,
```

That one line is the whole of who may see an organisation's customers. It is asked for the page, for its live connection and for every event, so no query, route or template repeats the check. The page asks `Stator.request.canReach(customers)` before it reads, which the types require.

An instance starts when the first person in its organisation opens the list. Its `load` reads the organisation's rows, and the framework awaits that before the page renders, so the first person is shown the full list like everyone after them.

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

## Who may write, asked three times

A guard is synchronous and the database is not, so a permission that lives in the staff table is checked in three places:

- **The guard reads the role from the session's claims.** Sign-in copied it there. This is fast, and it refuses a viewer before anything runs.
- **The write asks the staff table again**, in its own transaction. Claims are a copy, so a person demoted or suspended since sign-in still holds the old ones. `isAdmin` in `lib/customers.ts` and the `exists` clause in `suspendMember` are the checks that cannot be stale.
- **A suspended person's sessions are ended** when the database has taken the suspension, by a flow that hears the fact.

The audit row is written in the same transaction as the change it records. There is never a change with no record of who made it, and never a record of a change the database did not keep.

## Where data lives

The table is the record. `OrgCustomers` holds a copy of one organisation's rows while anyone is looking at them, because a list that several people watch and change is state they share. The search, the order and the page number are applied to that copy for each page, so a page of results costs no query.

The machine is the only thing that writes the table, so the copy and the table change together. A row action changes the copy at once and writes after. A form writes first and changes the copy when the database has taken it.

The log is the same shape. The `audit` table is the record, and `OrgAudit` holds its newest rows for the Log page. Nothing about the log is kept only in a machine, so a restart or a deploy loses none of it.

An instance nobody is looking at is let go after a minute, and `load` reads the rows again for the next person. What the machine keeps that is not in the table, a form in progress and a person's last write, does not outlive that.

This suits a list small enough to hold: a few thousand rows is comfortable. A table of millions is queried a page at a time, as this example did before it had organisations, and is not copied into a machine.

## What this example is and is not

It is a working admin, and its tests cover the data modules, the machines and the whole flow over HTTP. It is also an app Stator's features are tested against, so some of what it does by hand is expected to get shorter. The place to watch is the organisation's machine, which keeps each person's form in progress by hand.

For a real deployment you would add rate limiting on sign-in, the rest of staff management (inviting, changing a role, lifting a suspension), and a database with backups. A change of role would follow the suspension's path: the write in a transaction with its audit row, then a fact, then a flow that ends the person's sessions so they sign in again with the new role.

## Learn more

- Docs: https://docs.statorjs.dev
- [Where data lives](https://docs.statorjs.dev/recipes/where-data-lives/)
- [Fetching data: defer vs a machine](https://docs.statorjs.dev/recipes/defer-vs-machine/)
- [Forms and inputs](https://docs.statorjs.dev/guides/forms-and-inputs/)
