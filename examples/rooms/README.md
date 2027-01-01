# Rooms — a link you share, and who is in it

Friends are deciding what to do on Friday. One makes a room and shares the link. Everyone who opens it gives a name, proposes options, votes once and sees who else is here. The one who made the room ends the vote, and every open page shows the winner. Nobody signs in.

```sh
pnpm install
pnpm --filter stator-example-rooms dev
```

Open the link in two browsers, or on a phone, and watch the second person appear in the first one's list.

## What it shows

- **A machine for each room.** `machines/room.ts` is a shared machine with a key. `Room.at(id)` is one room, and `load` answers only for a room that was made, so a made-up link is a page that is not found.
- **Who a visitor is, without signing in.** The page sends to the room, and the room reads the session behind the event from `sender().session`: a reference the framework supplies, which is not the session's id. No payload says who anyone is.
- **Guards decide.** One vote for each visitor, and only the maker ends the vote. The page hides the buttons, and the guards are what refuse a second vote posted by hand.
- **Who is here.** `flows/room.ts` hears `Sessions` announce a page opening and closing, and the room keeps the list in memory. Someone whose tab is hidden is shown dimmed.
- **A page's own visitor.** A page is never given a session's reference, so `machines/visitor.ts` holds a copy of what the room knows about this visitor, for the page to show their name and the host's button.

## Where things are kept

| What | Where | Why |
| --- | --- | --- |
| the title, the options, the votes, the names and the host | `lib/rooms.ts`, a JSON file | it must outlast a deploy |
| who is here | the room's context, in memory | it is true of this process and this minute |
| what the room holds about me | the visitor's session machine | a copy for display |

`lib/rooms.ts` stands in for a database table, so the example needs nothing installed. A real app replaces the bodies of its three functions with queries. The file is `.data/rooms.json`, or wherever `ROOMS_FILE` says.

## What this example is not

The host is a session and not a person: opening the link on another device makes you a guest in your own room. There is no way to delete a room, and no limit on how many are made. An app with accounts keeps votes by account and guards on `sender().claims`.

## Learn more

- [A room, and who is in it](https://docs.statorjs.dev/recipes/a-room-with-who-is-here/) walks through this code.
- [Flows](https://docs.statorjs.dev/guides/flows/) and [shared machines](https://docs.statorjs.dev/guides/shared-machines/).
