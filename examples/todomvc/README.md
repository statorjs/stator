# TodoMVC · Stator

The [TodoMVC](https://todomvc.com) app, the Stator way — official stylesheet, canonical behavior, and a state story most implementations can't tell:

- **Reload the page. Your todos are still there.** No localStorage, no sync — the list lives in a session machine on the server, which is its natural home.
- **`machines/todos.ts` is the entire app logic**, UI-blind and unit-tested (`pnpm test`, no browser needed).
- **Filters are links** (`/?filter=active`) — URL state, not router state.
- **In-place editing as server state**: double-click dispatches `EDIT_START`, the row's *server* state flips it to a form, Enter submits it as a plain form POST. A small island (`templates/todo-edit.stator`) adds only what needs a browser: it focuses the field, and Escape cancels. View source on the wire inspector while you do it.
- The draft you're typing belongs to the browser: the input is a plain form field, keystrokes stay local, and Enter commits one typed event to the server. The form is reset when the event commits, so the field is empty for the next todo. There is no island for it.

```sh
pnpm install
pnpm dev        # live reload + the wire inspector
pnpm test       # the machine's rules, at unit speed
pnpm build && pnpm start   # production
```

Docs: https://docs.statorjs.dev · Reference app: https://demo.statorjs.dev
