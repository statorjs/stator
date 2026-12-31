# Weather

A forecast dashboard in a Metro, live-tile style: search for places, pin them, and flip between them. Forecasts come from [Open-Meteo](https://open-meteo.com), which needs no API key.

```sh
pnpm install
pnpm dev
pnpm test       # machines, the API client and the sky model, no browser needed
```

## What to look at

- `machines/forecast.ts` is a **shared machine with a key**: one instance for each place somebody is looking at. `load` fetches the forecast before the first page that names the place renders. The instance then fetches again on its own `after` timer, and is let go a minute after the last page on that place closes, which stops the timer. Nobody looking means nothing fetched, with no clock in the browser.
- **`load` is the guard on that machine.** Anyone may read a forecast, so `load` answers only for a place the server already knows (`lib/known-places.ts`): a default, or one the geocoder returned. Any other id in a URL is a page that is not found, and nothing is fetched for it.
- `routes/place/[id].stator` is one **live** page for one place. It names `Forecast.at(request.params.id)`, which is what keeps that instance held. A refreshed forecast reaches every tab open on that place over SSE.
- `machines/weather.ts`, `settings.ts` and `search.ts` are **session** machines: this visitor's places, units and search results.
- `lib/panels.ts` is plain functions that shape what each tile shows. A tile joins its place's forecast with the visitor's settings in one `read([forecast, settings], …)`, so it re-runs when that forecast or those settings change and for nothing else.
- Picking a search result sends its position, not the place: `search.ts` looks it up in the geocoder's results, so the coordinates the server fetches never come from the browser.
- Moving between places is a **navigation**, and the slide is the browser's view transition between two pages. `templates/pivot.stator` is a row of links, and `static/pivot.js` tells the transition which way the page is going and turns a swipe into a move to the next place. A browser without cross-document view transitions gets a plain page load.
- Adding a place sends the page to it. `ADD_PLACE` in `machines/weather.ts` names where to `navigate`, and the event reaches that machine through a flow from the search.
- `lib/open-meteo.ts` is the API client. It is plain code that the forecast machine calls, and nothing in it knows about Stator.
- Several tiles are **client islands**. `templates/live-sky.stator` draws the sky on a canvas, `templates/location-search.stator` debounces typing before it dispatches a search, and `templates/app-bar-ctl.stator` runs `lib/view-mode.ts`, an ordinary machine, in the browser.

The app makes outbound requests to Open-Meteo's forecast and geocoding APIs. A forecast is held in memory while somebody is looking at its place, and fetched again the next time somebody does. Each visitor's places and settings are in memory too, unless you copy `.env.example` to `.env.local` and set `REDIS_URL`.

## Learn more

- Docs: https://docs.statorjs.dev
- Reference app: https://demo.statorjs.dev ([source](https://github.com/statorjs/stator/tree/main/apps/store))
