# Rooms — a link you share, and who is in it

Pick a question and you get a link to share. Everyone who opens it is given a name, votes once and sees who else is here. The one who started the poll closes it, and every open page shows the answer. Nobody signs in.

```sh
pnpm install
pnpm --filter stator-example-rooms dev
```

Open the link in two browsers, or on a phone, and watch the second person appear in the first one's list.

## What it shows

- **A machine for each room.** `machines/room.ts` is a shared machine with a key. `Room.at(id)` is one room, and `load` answers only for a room that was made, so a made-up link is a page that is not found.
- **Who a visitor is, without signing in.** The page sends to the room, and the room reads the session behind the event from `sender().session`: a reference the framework supplies, which is not the session's id. No payload says who anyone is.
- **Guards decide.** One vote for each visitor, and only the one who started the poll closes it. The page hides the buttons, and the guards are what refuse a second vote posted by hand.
- **Who is here.** `flows/room.ts` hears `Sessions` announce a page opening and closing, and the room keeps the list in memory. Someone whose tab is hidden is shown dimmed.
- **A page's own visitor.** A page is never given a session's reference, so `machines/visitor.ts` holds a copy of what the room knows about this visitor, for the page to show their name, their vote and the host's panel.

## Nothing a visitor types is shown to anyone

The example is built to be left running in public. A room asks one of the ready-made questions in `lib/presets.ts`, a vote has to be one of that question's options, and a visitor is given a name from `lib/names.ts` and not asked for one. There is no text field anywhere. A room is forgotten a day after it was made.

An app among people who know each other would take a title and a name as any form does, with a schema on the event.

## Where things are kept

| What | Where | Why |
| --- | --- | --- |
| which question, the votes, the names and the host | `lib/rooms.ts`, a JSON file | it must outlast a deploy |
| who is here | the room's context, in memory | it is true of this process and this minute |
| what the room holds about me | the visitor's session machine | a copy for display |

`lib/rooms.ts` stands in for a database table, so the example needs nothing installed. A real app replaces the bodies of its three functions with queries. The file is `.data/rooms.json`, or wherever `ROOMS_FILE` says.

## What this example is not

The host is a session and not a person: opening the link on another device makes you a guest in your own poll. Nothing limits how many rooms one visitor makes. An app with accounts keeps votes by account and guards on `sender().claims`.

## Learn more

- [A room, and who is in it](https://docs.statorjs.dev/recipes/a-room-with-who-is-here/) walks through this code.
- [Flows](https://docs.statorjs.dev/guides/flows/) and [shared machines](https://docs.statorjs.dev/guides/shared-machines/).
