<p align="center">
  <img src="docs/ots-logo.svg" alt="OTS — On the Spot" width="720">
</p>

<p align="center">
  <strong>Find something happening near you, party up with friends and get in —<br>or put your own plans on the map and fill the room.</strong>
</p>

<p align="center">
  <a href="https://cri445.github.io/OTS-On-the-Spot-/"><strong>Open the live demo</strong></a>
  &nbsp;·&nbsp;
  <a href="https://cri445.github.io/OTS-On-the-Spot-/OTS.html">Get it as one file</a>
  &nbsp;·&nbsp;
  <a href="#run-it">Run it yourself</a>
</p>

<p align="center">
  <a href="https://github.com/Cri445/OTS-On-the-Spot-/actions/workflows/ci.yml"><img src="https://github.com/Cri445/OTS-On-the-Spot-/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
</p>

![The map: price pins coloured by vibe, with the list of activities beside it](docs/screenshots/map.png)

A host who is short on people — a party, a tennis court with a free slot, a table with empty chairs — pins the activity on the map and sets a price to join. Guests browse the map, filter by mood, pay and get a ticket. OTS earns a small listing fee from the host and 5% of every ticket.

## Try it

**In your browser, nothing to install.** The [live demo](https://cri445.github.io/OTS-On-the-Spot-/) is the complete app running inside the page: there is no server behind it, no real money moves, and everything you do stays in your browser. You arrive logged in; press **Demo guide** in the top bar and it walks you through every side of the app.

**As a single file.** [`OTS.html`](https://cri445.github.io/OTS-On-the-Spot-/OTS.html) is the same demo packed into one self-contained file (about 5 MB, real street maps of four cities included). Open the link and save the page, or take the file from the [`gh-pages` branch](https://github.com/Cri445/OTS-On-the-Spot-/tree/gh-pages). Double-click it, e-mail it, or upload it to any web host — it needs nothing else.

**On a phone, like an app.** Open the live demo and choose *Add to Home Screen* (iPhone: the Share button; Android: the browser menu, or **Demo guide → Keep OTS on your home screen**). It gets its own icon and opens without the browser's address bar. The live demo keeps a copy of itself in the browser, so after the first visit it opens without a connection too; the map then is the one the app carries with it.

**On your machine, with the real server.** See [Run it](#run-it).

## A look around

| | |
| --- | --- |
| ![An activity page with venue pictures, an 18+ limit and the join box](docs/screenshots/activity.png) **An activity** — pictures of the venue, who can join, and one button to get in. | ![The demo guide: five people to become and things to try](docs/screenshots/guide.png) **Demo guide** — become a guest, a host, a friend or a 16-year-old with one tap. |
| ![A group of three with their spots held while everyone pays](docs/screenshots/group.png) **Party up** — the whole group gets in, or nobody is charged. | ![A 16-year-old turned away from an 18+ activity](docs/screenshots/age-limit.png) **Age limits** — checked against the guest's scanned ID. |
| ![A host's door list with guests checked in](docs/screenshots/door-list.png) **Door list** — check guests in by name, code or QR. | ![A ticket with its QR code](docs/screenshots/ticket.png) **Ticket** — a QR code and a door code. |
| ![The host form](docs/screenshots/host.png) **Hosting** — title, photos, price, who can join. | ![The platform's revenue page](docs/screenshots/admin.png) **Revenue** — listing fees plus 5% of every ticket. |
| ![The Earth as a globe among the stars, with a mark on every place that has something on](docs/screenshots/globe.png) **The whole Earth** — zoom out and the map rounds into a globe; every new demo has another world of activities on it. | ![An activity far away, priced in the money of its country, with its hours on the clock of the place](docs/screenshots/far-away.png) **Local money, local time** — yen in Tokyo, francs in Zürich, and the hour on the wall where it happens. |
| ![Zürich on the real map, every sample activity at a real place](docs/screenshots/city.png) **Four cities** — New York, Zürich, Berlin and London, each activity at a real place that fits it. | ![Berlin on the map the app carries with it](docs/screenshots/offline-map.png) **No connection, still a real map** — real streets for the four cities travel inside the app. |

<p align="center">
  <img src="docs/screenshots/phone-map.png" alt="The map on a phone" width="200">
  &nbsp;
  <img src="docs/screenshots/phone-globe.png" alt="The globe on a phone" width="200">
  &nbsp;
  <img src="docs/screenshots/phone-activity.png" alt="An activity on a phone" width="200">
  &nbsp;
  <img src="docs/screenshots/phone-guide.png" alt="The demo guide on a phone" width="200">
</p>

<sub>The venue photographs are sample content from [Unsplash](https://unsplash.com) (sources in [`server/art/photos`](server/art/photos/README.md)); the profile pictures are drawn by the app itself. The maps in these pictures are [OpenStreetMap](https://www.openstreetmap.org/copyright)'s (© OpenStreetMap contributors); the globe is drawn from [Natural Earth](https://www.naturalearthdata.com), which is in the public domain; the last one is the app's own offline map, drawn from the same data, which takes over whenever map tiles cannot be loaded.</sub>

## What's in it

**For guests**

- A map of activities with price pins coloured by vibe — **calm** (bowling, board games), **lively** (parties, karaoke), **active** (tennis, football).
- **Places that stand close together share a number**: where pins would lie on one another, or closer than a finger can tell apart, the map shows one round mark with the number of activities under it, in a ring of their vibes' colours. Press the number (or tap it, or reach it with Tab and press Enter or the space bar) and the map flies in until it falls apart into smaller numbers and single pins; press again to go on. Activities at the very same address cannot be parted by any zoom, so their number opens a short list to choose from. The count beside the map is always the sum of what the marks in view stand for.
- **The real world map**, always: OpenStreetMap while there is a connection, and a real map the app carries with it when there is none — every street of New York, Zürich, Berlin and London, and the true outline of the world everywhere else. Nothing on it is made up.
- **The whole Earth as a globe**: zoom out past a continent and the map rounds into a globe among the stars. Turn it with a finger, the mouse or the arrow keys, and every place with something on carries a mark with the number of activities there. Press a mark and the globe comes closer until it is the street map again, at that place. "The whole world" under *Jump to a city* goes there in one step, and a search turns the globe to face what it found.
- Filters that combine: vibe, category, tags, when, price, ID-verified only, and "room for my group of N".
- **Prices in local money**: an activity is priced, paid for and refunded in the currency of the country its pin is in. Dollars in New York, francs in Zürich, euros in Berlin, pounds in London, yen in Tokyo, written the way each is written (no cents on a yen, three decimals on a Kuwaiti dinar). The price filter of the map is in the money of the place it is looking at, and on the globe, which looks at no one place, in the app's own (`CURRENCY`); the filter sheet says which. The two CFA francs, which nearly every language writes alike, go by their codes (XOF, XAF).
- **Times on the clock of the place**: the day and the hour of an activity are the ones on the wall where it happens. Read from somewhere that keeps another clock they are marked, "Tomorrow 7:00 PM local time", on the cards, the activity page, the ticket, the door list and once more on the sheet you pay on; "Today" and "Tomorrow" go by the calendar there. Where your clock and the place's agree, a time reads as it always did. A host types times on their own clock, and the form says what hour that is at the pin when the pin keeps another one. A clock is only claimed where it is known: an activity posted from far away, on a clock its pin's country does not keep, is shown on your own clock and not marked.
- Join in two taps: pick a payment method, get a ticket with a QR code and a door code.
- **Party up**: start a group, share the invite link, and get in together. Either the whole group gets a spot or nobody is charged. The leader can pay for everyone, or everyone pays their own share while the spots are held for 10 minutes.
- Full refund if you cancel more than 2 hours before the start, or if the host cancels.
- A profile with a picture and a short bio; every host has a public page showing what they're hosting.
- **Two-step login**: optionally protect your account with a 6-digit code from an authenticator app, with one-time recovery codes as a fallback.

**For hosts**

- Post an activity: title, category, vibe, tags, time, a pin on the map (address search or click), number of spots, and price (or free).
- **Photos of the venue**, free: up to eight per activity. The first is the cover — it leads the page and shows in the list on the map. Photos can be changed at any time, even after guests have joined.
- Choose who can join: **Open**, or **ID-verified only** — then every guest has scanned their ID and you see their legal name on the door list.
- **Age limit**: 16+, 18+, 21+ or any age you set. It is checked against the date of birth on each guest's scanned ID, counted on the day of the activity — a 15-year-old can't get into a 16+ activity, alone or with a group.
- Keep a home address private: the map shows the rough area, and guests get the exact address once they've joined.
- Door list with check-in (tap a name, type the ticket code, or scan the ticket's QR with your phone camera) and a CSV download of who was there.
- The price field follows the pin: move it across a border and the form says which money the price is in now, and sends nothing until the price has been typed again or kept with one press: 200 francs never become 200 yen by themselves. Once a guest has joined, place and price are locked, and so is the currency.
- Wallet: earnings are pending until the activity ends, then can be paid out. Whoever hosts in two countries has a balance in each currency. They are never added up, and each is paid out by itself.

**For the platform**

- `/admin` shows OTS revenue: listing fees plus commission, one set of figures for every currency there is money in. Visible to the e-mails in `ADMIN_EMAILS`.

**The look**

- The logo is drawn in code (`src/components/Logo.tsx`): an **O** with a trapezoid slice out of the bottom, a **T** and an **S** each with a piece sliced off and nudged outwards.
- On the first visit of a session the O arrives in five pieces from random spots across the screen and locks together. The demo guide can replay it.
- The colours are one fade, from baby blue into the darkest navy. Every page lies on its dark end, a galaxy of deep blues, with light cards floating on it.
- Every fade runs from light on the left to dark on the right, and a field of triangles carries it, the way a newspaper prints a grey: specks where the fade is bright, growing until they all but touch where it is dark. The logo's O is a dial: it starts white, and its colours run round the ring through the blues into a navy that is almost black, each fading into the next. The pattern of triangles runs through the whole arch, each triangle in the colour the dial has a stretch further on: strong on the blues, ever paler along the white, and all but gone only at the very end of the white. The pieces cut off the T and the S wear the same dial, laid out straight from left to right. The same dial is at work wherever the app waits for something: it lights up from its white start towards its dark end and falls back, and when an answer takes longer than a second, or there is no connection, a notice with the dial says so and the app carries on by itself once it can.
- The field and the dial are drawn by `scripts/build-halftone.cjs`. It writes `src/halftone.css`, `src/lib/brand-art.ts` and the marked parts of `public/favicon.svg` and `docs/ots-logo.svg`: to change them, change a number in the script and run it again (`node scripts/build-halftone.cjs`) rather than editing those files. The field comes as strips with more or fewer triangles across, and each thing wears the one that suits its width: the page and the bars across it (`--tri-page`, which changes with the width of the window), banners and cards (`--tri-md`), buttons as wide as their card (`--tri-btn-wide`), buttons as wide as their words (`--tri-btn`), and pills, pins and tiles (`--tri-sm`). The bars of a phone count their triangles from the top of the screen, as the page does, so the field runs on unbroken from the page into each bar.

## The demo guide

In demo mode a **Demo guide** button sits in the top bar. It offers:

- **Five people to become**, each with one tap: *Demo* (a verified adult who can also see the platform's revenue), *Maya* (a host with guests on her door list), *Sam* (a verified friend), *Lia* (not ID-verified, so ID-only doors stay shut) and *Tim* (verified and 16, so he is let into 16+ activities and turned away from anything older).
- **Things to try**, each one tap away: join an activity, party up with sample friends, see an age limit at work, run a host's door, host your own, and follow the money from a ticket to the host's wallet and the platform's books.
- **Four cities** with sample activities — New York, Zürich, Berlin and London — and a "Jump to a city" control on the map. In each of them every sample sits at a real place that fits it: the picnic on a park lawn, the tennis on public courts, the kayaks on the water.
- **The rest of the world** has something on too: zoom out and there are 150 to 200 made-up activities in cities on every continent, one to three to a city, a different set for every new demo. Their hours are the real hours of their cities: a morning run in Seoul starts in the morning on Seoul's clock, summer time and the date line included. The samples of the four cities, and those you drop on the map yourself, are on your own clock instead, so that tonight's party is tonight for whoever visits.
- In the browser-only demo: **skip a day ahead** (activities end and earnings become payable) and **start over**.
- In the browser-only demo, **a bad connection, simulated**: a switch for a slow connection (every answer takes about two and a half seconds) and one for none at all, to see what the app does while it waits. `?connection=slow` or `?connection=none` in the address starts the demo that way.

Every sample activity comes with photographs of its venue and every sample member with a profile picture, so the demo shows what the app looks like with real content in it. The profile pictures are drawn by the app rather than taken from photographs, so that no real person's face stands in for a made-up member.

The places are real, the events are not, so no real business appears to host one. Outdoor samples are at public places: parks, public courts and pitches, riverside paths, market squares. What happens indoors is only ever placed at a street corner, a street or a square, with no venue named and no house number, and the homes and the courtyard party keep their exact spot hidden until you have joined. The list is in [`server/demo-places.ts`](server/demo-places.ts); its coordinates come from [OpenStreetMap](https://www.openstreetmap.org/copyright). "Drop sample activities here" works anywhere else on Earth too: there the samples are scattered around the middle of the map under the address "Sample meeting point near you", because nothing is known about the neighbourhood.

The same goes for the activities in the rest of the world, which [`server/demo-world.ts`](server/demo-world.ts) makes up afresh for every new demo. All that is known of their cities is where the centre is, so each is a pin within a kilometre of it whose exact spot is hidden until you have joined, under the address "Sample meeting point near the centre of" the city. None of them names a venue, a business or a brand, none is about alcohol, each starts at an hour that suits it by the sun where it is, and picnics and the like keep away from places where it is winter. A photograph is used only where it shows the activity and not a place; otherwise the app shows a drawing of its own, or the cover it draws for any activity without a photo. The cities are in [`server/demo-world-cities.ts`](server/demo-world-cities.ts): two hundred of them, picked from the populated places of [Natural Earth](https://www.naturalearthdata.com/) (public domain) by `scripts/build-world-cities.cjs`, large cities first but spread out, and none within 60 km of the four demo cities. Cities in countries at war or closed to visitors were left out by hand; that list is in the script.

## How the money works

| | Default | Setting |
| --- | --- | --- |
| Listing fee, standard pin | $1 | `LISTING_FEE_STANDARD_CENTS` |
| Listing fee, featured (highlighted pin, first in the list) | $2 | `LISTING_FEE_FEATURED_CENTS` |
| OTS cut of each ticket | 5% | `COMMISSION_BPS` |

A guest pays the price the host set. The host receives the price minus 5%; OTS keeps the 5%. Example: a $12.50 ticket pays the host $11.87 and OTS $0.63. Free activities cost guests nothing and earn no commission — the host still pays the listing fee.

Every movement is written to a ledger (`ledger` table), so host balances and platform revenue are always the sum of their entries.

### One currency per activity

The currency of an activity is that of the country its pin is in. The server works it out by itself from the pin, with the outlines of all countries that it carries along ([`shared/currencies.ts`](shared/currencies.ts)); it needs no network for it, and it never takes a currency from a request. The listing fee, the tickets, the refunds, the 5% cut and the payout of that activity are all in that one currency. Amounts are whole numbers of its smallest unit (cents, pence, whole yen, fils), and the 5% is rounded in that unit: 5% of ¥1,850 is ¥93.

Nothing is ever converted, and no two currencies are added up. A wallet, the hosting page and the revenue page show one set of figures for each currency.

The fees above are written in `CURRENCY` (US dollars unless set otherwise). What they come to elsewhere is read off a table in [`shared/money.ts`](shared/money.ts) that gives OTS's own price for "one dollar" in every currency: 1 euro, 1 pound, 1 franc, 150 yen, 1,500 won, 1.50 Canadian dollars, 90 rupees. These are prices OTS has set, friendly round numbers, **not exchange rates**, and nothing looks a rate up. So a standard pin costs $1, €1, £1, CHF 1, ¥150 or ₹90, a featured one twice that, and the price limits (1 to 500 dollars) follow the same table: ¥150 to ¥75,000. `fromUsd(usdCents, currency)` does the sum. To change what OTS charges somewhere, change the line of that currency in the table.

How exact is "the country its pin is in"? The outlines are [Natural Earth](https://www.naturalearthdata.com/)'s 1:10 million map (public domain, read through the `world-atlas` package), thinned to fit in the page: about 300 m along land borders, 500 m on coasts that face another country, coarser on open coasts. A point just off the drawn coast, on a pier or a small island, takes the nearest country within 30 km. That is right for every city centre tried, including Basel, Geneva, Strasbourg, Detroit and Windsor, San Diego and Tijuana, Singapore and Johor Bahru, Copenhagen and Malmö. Within about a kilometre of a border it can name the neighbour: the old town of Konstanz comes out Swiss. There the address search helps. When it names a country for the pin, the form sends that along, and the server believes it only if its own outlines put the pin in that country or within 10 km of it. Borders are drawn as Natural Earth draws them, which is how they are held on the ground, not a statement about any dispute. `node scripts/build-countries.cjs` rebuilds the outlines.

A database from before currencies were kept needs nothing done to it: its rows have no currency written down and count as being in `CURRENCY`.

## Demo mode — what is simulated

The app runs in demo mode (`DEMO_MODE=true`, the default). **No real money moves and no identity documents are checked** — in demo mode, and also with demo mode switched off: payments and the ID check are built-in stand-ins until real providers are written.

| Area | As it comes | To go live |
| --- | --- | --- |
| Payments | Two fake cards: one always approves, one always declines | Implement `PaymentProvider` in `server/payments.ts` (e.g. Stripe PaymentIntents with manual capture) |
| Host payouts | Recorded in the ledger only | Transfer funds in `requestPayout` (e.g. Stripe Connect) |
| ID verification | Accepts the name and date of birth typed in; the photo never leaves the browser | Implement `IdentityProvider` in `server/identity.ts` (e.g. Stripe Identity, Onfido, Veriff) |

Because the ID check is simulated, **age limits are only as trustworthy as what people type** until a real ID service is connected.

Two-step login and photo uploads are real, not simulated. Photos are shrunk in the browser before upload (which also strips location data from the file), checked by content on the server, and stored in the database.

Before taking real payments you will also want e-mail verification and password reset, terms of service and a privacy policy, a way for members to report an activity or a photo, and legal advice on letting under-18s join and pay — the rules differ by country. Set `DEMO_MODE=false` to switch off the demo guide, the personas and the sample content. That alone does not make anything real: while the stand-ins are in place the app keeps a "simulated" note at the checkout, at the ID check, next to payouts on the wallet and on the revenue page, `/api/config` reports `simulated: { payments, identity }`, and the server prints a warning when it starts. `scripts/notices-check.cjs` opens a running server in a browser and checks those notes.

## Run it

You need [Node.js](https://nodejs.org) 22.13 or newer.

```bash
npm install
npm run dev
```

Open <http://localhost:5173>. The map starts with sample activities in four cities, and more all over the world; press **Demo guide**, or use **Log in as Demo** on the log-in page (`demo@ots.app` / `demo1234`).

| Command | What it does |
| --- | --- |
| `npm run dev` | Web app on :5173 and API on :3001, both reloading on change |
| `npm test` | API test suite (fees, commission, ID rules, refunds, groups, demo …) |
| `npm run typecheck` | Type-check the web app, the server and the browser-only demo |
| `npm run build` then `npm start` | Production build, served by one process on :3001 |
| `npm run build:demo` | The browser-only demo, as a folder of static files in `dist-demo/` |
| `npm run build:file` | The same demo as one self-contained file, `dist-file/OTS.html` |
| `npm run build:embed` | A variant of that file for hosts that show a page inside a sandboxed frame |
| `npm run smoke` | Builds the demo all three ways and drives it in a real browser, the way the publishing workflow does. Needs Playwright once: `npm install --no-save playwright`, then `npx playwright install chromium` |

## Publishing

There are three ways to put OTS in front of people.

**1. The browser-only demo on GitHub Pages.** `npm run build:demo` writes plain static files that run the whole app — server logic included — inside the visitor's browser, with their data kept in that browser. The workflow in `.github/workflows/ci.yml` publishes it to the `gh-pages` branch on every push to `main`, but only once that same commit has passed the type-check, the tests and the browser checks (`npm run smoke`); a commit that fails any of them leaves the live demo as it was. **Run workflow** on the Actions page does the same by hand. If the live demo link shows "404", switch Pages on once: repository **Settings → Pages → Build and deployment → Deploy from a branch → `gh-pages` / root**.

Served over https, that folder also registers a small service worker (`demo/sw.js`, written to `dist-demo/sw.js` with the names of the built files), which is what lets the demo open without a connection and sit on a home screen. Any static host works the same way: upload the contents of `dist-demo/`.

**2. One file, anywhere.** `npm run build:file` writes `dist-file/OTS.html`. Upload it to any web host, attach it to an e-mail, or open it from disk.

**3. The real thing, with a server.**

```bash
npm run build
NODE_ENV=production npm start
```

One Node process serves both the API and the built web app on `PORT`. Data lives in a single SQLite file (`DATABASE_PATH`, default `data/ots.db`) — put it on a persistent disk and back it up. Behind a reverse proxy or on a platform like Render or Fly, set `TRUST_PROXY=1` and serve over HTTPS. This is the version to build on when real payments and ID checks are connected; the browser-only demo is for showing the product, not for running it.

## Configuration

Copy `.env.example` to `.env`. Everything is optional; the file lists the defaults. The most useful ones:

- `DEMO_MODE` — on by default. A server in demo mode is for showing the app around, not for facing the public: anyone can become one of the demo people without a password, and the Demo login can open the revenue page. The demo people are put back the way they are defined each time someone becomes one and each time the server starts, so one visitor cannot change them for the next. What a visitor does as one of them (tickets, activities, photos) stays. Set it to `false` before real members sign up. On a database that was used in demo mode, the next start then puts the demo away: the Demo login and its published password stop working, anyone still logged in as a demo person is logged out, the sample activities that are still coming up are called off, and `demo@ots.app` no longer counts as an admin even if `ADMIN_EMAILS` lists it. Switching demo mode back on brings all of it back. What was bought and earned while the demo ran stays in the ledger and on the revenue page, so for clean books start real use on a new database file.
- `MAP_CENTER_LAT`, `MAP_CENTER_LNG`, `MAP_ZOOM` — where the map opens.
- `CURRENCY` — ISO code of the currency the fees and price limits below are written in (default `USD`). An activity is priced in the currency of the country its pin is in; this one is used where a pin lies in no country, and for everything a database held before currencies were kept. See "One currency per activity" above.
- `ADMIN_EMAILS` — who can open `/admin`. Signing up does not prove who owns an address, so a listed address cannot be signed up with from the app. Sign up first and list your address afterwards, or set `ADMIN_SETUP_CODE` and send it along as `adminSetupCode` when creating that one account (`.env.example` shows the command).
- `MIN_ACCOUNT_AGE` — the youngest age allowed on OTS (default 16). Hosts can set a higher limit per activity, never a lower one.
- `TILE_URL` — map tiles. The default is OpenStreetMap's public tile server, which is fine for development but [not meant for heavy production use](https://operations.osmfoundation.org/policies/tiles/); switch to a tile provider before launch. Set it to `offline` to always use the offline map that ships with the app (`sketch`, its older name, still works). That map also takes over by itself wherever the tile server cannot be reached, also when that happens in the middle of a visit, and gives way again once the real tiles can be had: it shows the real world, with every street for some 9 km around the centres of New York, Zürich, Berlin and London, and coast, borders and city names everywhere else. Its data is from OpenStreetMap (© OpenStreetMap contributors, Open Database License), read through the Protomaps basemap, with outlines from Natural Earth; see [`src/lib/offline-map-data/SOURCES.md`](src/lib/offline-map-data/SOURCES.md).
- `GEOCODER_URL` — address search on the host form (OpenStreetMap Nominatim by default; set it empty to turn search off).
- `TRUST_PROXY` — set it to `1` behind a reverse proxy or on a hosting platform, so the server sees each visitor's own address and knows the page is served over HTTPS. Leave it empty when visitors reach the server directly. A production start without it prints a warning.

## Project layout

```
shared/    Types, categories/vibes/tags and money maths used by both sides
  money.ts        every country's currency, OTS's price per currency, writing and reading amounts
  currencies.ts   which country a point lies in (country-shapes.ts holds the outlines, written by scripts/build-countries.cjs)
server/    Express API + SQLite (Node's built-in driver)
  activities.ts   listing, filtering, creating, editing
  booking.ts      joining, tickets, refunds
  groups.ts       party up: holds, split payments, all-or-nothing confirmation
  hosting.ts      door list, check-in, wallet, payouts, admin figures
  money.ts        the currency of a pin, and the fees and limits in it
  payments.ts     payment provider interface + demo provider
  identity.ts     ID verification interface + demo provider
  images.ts       profile pictures and venue photos
  twofactor.ts    two-step login (totp.ts holds the code maths)
  db.ts           schema and migrations — older databases upgrade themselves on start
  demo.ts         demo mode: sample activities in four cities, personas, helpers
  demo-places.ts  the real place of every sample activity in each of the four cities
  demo-world.ts   made-up sample activities in cities all over the world (demo-world-cities.ts is the table of cities)
  art/            demo mode's pictures: venue photographs (photos/), drawn scenes for the rest, drawn profile pictures
  test/           API tests
src/       React web app (Vite)
  pages/          one file per screen
  components/     map, cards, checkout sheet, ID verification, demo guide, logo and opening animation
  lib/            formatting, the offline map and its data, small helpers
demo/      The browser-only demo: runs server/ inside the page on an in-browser database
scripts/   smoke.cjs (serves the built demo and runs the two browser checks against it), demo-smoke.cjs (goes through
           the demo the way a visitor does), ui-check.cjs (looks at every screen on a laptop and on a phone, and at the
           look itself: light on the left, dark on the right), globe-check.cjs and map-pins.cjs (what the two checks
           share), notices-check.cjs (against a running server: the app says what is simulated),
           serve-static.cjs, screenshots.cjs (takes the README's pictures), single-file.cjs,
           copy-photos.cjs (part of `npm run build`), build-offline-map.py (rebuilds the data of the offline map),
           build-halftone.cjs (draws the field of triangles that carries the brand's fades, and the dial of the logo),
           build-countries.cjs (thins the outlines of the countries for the currency look-up),
           build-world-cities.cjs (picks the cities for the sample activities all over the world)
docs/      README pictures
```
