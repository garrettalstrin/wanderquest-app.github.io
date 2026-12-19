# WanderQuest

A travel journal web app for students studying abroad in Europe, and for older adults
who want to document and collage their trips. Users plan landmarks, mark them visited ("I'm here") when they
get there, collect city stamps, keep a photo journal, and find trains, buses and flights.

Live site: https://zalstrin-cell.github.io/wanderquest/
Repo: https://github.com/zalstrin-cell/wanderquest (public, GitHub Pages from `main`, root)

## How it's built

Plain HTML, CSS and JavaScript. No framework, no build step, no backend.

- `index.html` – shell: tab bar (Home, Explore, Travel, Passport), bottom sheet, toast
- `app.js` – everything else: hash router, views, sheets, visits, journal, backup
- `data.js` – `window.WQ_DATA`: 28 countries (every EU member plus the UK), 52 cities, 408 places
  (coords, points, photo, `type`: sight / nightlife / sports / food).
  Each city also has `code`, `accent`, `tz`, `lang`, `phrases`, `money`, `plugs`, `sos`.
- `styles.css` – all styling; design tokens at the top of the file
- `sw.js` – service worker for offline use
- `vendor/supabase.js` – Supabase client library; `vendor/leaflet/` – map library (Explore); `supabase/setup.sql` – database setup
- `manifest.json`, `icons/` – install to home screen

Routes: `#/welcome` (onboarding; `#/welcome/edit` to edit), `#/login`, `#/home`, `#/explore`,
`#/city/<id>`, `#/travel[/<toCityId>]`, `#/journal` (Passport). `#/plan` redirects to Home.

Layout (Dec 2026 overhaul, photo-first, few buttons): full-bleed photo heroes and sideways
photo "rails" that scroll across the screen.
- Home: hero (city photo, "Hi name", city, dates or "Studying abroad", progress bar "N of M
  places visited"; initials button opens the Settings sheet) → Next up (first saved place in your
  city not yet visited, with "I'm here" + Directions; hidden when none) → Your wishlist (rail of hearted cities, same tall city cards as Where next,
  "Plan a trip" link to Travel; hidden when empty) → Saved places: one rail of compact city cards (city's best-known photo on top = its first
  sight with a photo, then up to 4 saved places as rows, "N more · See all"), home city first → Where next rail (closest cities by straight-line km,
  leaving out wishlist cities), with "Good to know" (see City) before it. Hearting or un-hearting a city on Home redraws it so the city
  moves between the two rows. Home has no journey/stamps section; that lives only in Passport.
- Explore: search box with type-ahead suggestions (countries, cities and places; prefix and
  word-start matches, mid-word only from 3 letters; accents ignored; arrow keys + Enter work;
  a city opens its page, a place opens its sheet, a country opens its sheet) → region chips
  (All of Europe, British Isles, Western, Southern, Central, Nordic & Baltic, Southeast; `REGIONS`
  in app.js) → interactive map (Leaflet 1.9.4 in `vendor/leaflet/`, loaded only on Explore; standard
  OpenStreetMap tiles with OSM credit, greyed with a CSS filter. CARTO tiles now need an API
  key, so don't switch back without one). Country outlines come from `countries.geo.json`
  (Natural Earth 1:50m via world-atlas, public domain, our 28 countries only, simplified to
  ~40 KB): visited countries are shaded stamp green; tapping a country opens its sheet. A counter
  on the map shows "N of 28 countries · N cities visited". Every city is a pin in its accent
  colour (home city bigger, red ring = on your list); a visited city is a bigger stamp-green pin
  with a white check and its name always shown. Pins that would overlap are grouped into a
  numbered bubble (green border + "✓n" badge if it holds visited cities) that zooms in when
  tapped; other names show from zoom 6. Tapping a pin shows
  a photo preview card with "Open X" and a heart. A region chip flies the map there and shows
  only that region below. Below the map: one rail of country photo cards per region (green
  "Visited" badge and ring when visited); tapping a country opens a sheet with a big tick-off
  button ("I've been to X"; stored in `state.visitedCountries`, no points or stamps) and its
  cities (photo, visited check, places, heart). A country also counts as visited when you've
  visited one of its cities (`visitedCountries()` in app.js); then the sheet says so instead of
  showing the button. Passport's country list uses the same set.
- City: hero with back + heart, one line of facts, "Getting to X" button, filter tabs (All / Sights / Nightlife /
  Sports / Food & markets, only types the city has), places as big photo cards with a bookmark
  button (= saved places, `plan`). Tap a card for the sheet
  ("I'm here", Save place, Directions). After the places: "Good to know" rail (`goodToKnow()`):
  emergency number first (tap to call), the city's three `phrases` (local word big), local time
  (other cities only, from `tz`), money, plugs.
- "I'm here": a verified visit (GPS within 300 m) is saved the moment the check passes
  (`recordVisit()`), then the stamp sheet shows "N of M places visited" and offers "Add a photo
  or note" (opens the journal editor for that visit). Too far / no location: "Try location again"
  or "Log visit without points" (saved, no points).
- Passport: dark cover (initials open Settings; "Share my passport" uses the Web Share API or
  copies text), a reminder card when there's no account but there is data ("Your passport is only
  on this phone" → Create account), stamps rail + visited countries with their
  cities, journal collage.
- Settings sheet: edit setup, account (create/log in/change password/log out), backup.
  There is no separate Plan page; saving happens on photos.
- Travel ("postcards", Dec 2026; replaced the boarding pass): title + two city photos side by
  side (From left, To right) with name, station and a "Change" pill (a native select laid over
  it), a round swap button and the km between them on the seam. Plain `#/travel` is the
  suggested trip: from the home city to the closest city on the wishlist (`wishCities`), with a
  "Suggested trip" note (no wishlist: closest city overall). `#/travel/<city>` keeps the From you
  last chose. The app has no prices, so "cheapest" is answered by linking out: "Which city on your
  list is cheapest?" lists wishlist cities from home (by km) with a "Check price" link each (Google
  Flights search) and a Skyscanner "Everywhere" link from the home airport
  (`/transport/flights-from/<iata>/`, cheapest destinations first). Then optional date, "Ways to get to X"
  tiles (one per booking site, labelled by mode: flights, trains and buses, trains, every way),
  the price-alert tip, and a "More trips from X" rail.
- No empty sections: Home with nothing saved shows "Start your list" (home city landmarks with
  bookmarks); no stamps (Passport) shows a "Your first stamp" photo card; empty journal shows a big
  "Add your first memory" button.
- Wide screens: `main` is full width on v2 pages; content lines up on `--edge` (centred 1200px
  column) while photos run edge to edge; landmarks become a grid.

First run: with no profile saved, every route goes to `#/welcome`. Someone new first sees an
intro screen (three tilted city photos, "Your time abroad, one stamp at a time", three points,
"Get started" / "I already have an account"), then a 4-step onboarding
(first name, optional last name, birthday (age is worked out from it with `ageFrom()`, 13+ only;
older profiles that only have a fixed `age` keep it until a birthday is added; Passport shows
"Age N"), and an optional "Save your passport to an account" box with
email + password; "Create account" or "Continue without an account" (account can be made later in
Settings; if Supabase can't be reached the error says so) → studying abroad or traveling → city: search box or country dropdown that then lists its cities, a one-city country picks it; trip dates for travelers → wishlist: places in your city + "Weekend trips from X", other
cities closest first with km; no term question) with a passport
card that fills in as you type. It ends on `#/home`.
The approved design is the Claude design canvas "WanderQuest onboarding".

Data lives on the device and, when logged in, in the user's Supabase account:
- `localStorage["wanderquest.v3"]` – `{ profile (incl. `birthday` YYYY-MM-DD), wishCities, visitedCountries, todo, plan, visits, memories, travelFrom, savedAt }`, copied to the account when logged in.
  Wishlist places from onboarding go into `plan`.
- IndexedDB `wanderquest-photos` – photo blobs (downscaled to 1600px JPEG)
- "Save backup" / "Restore backup" on the Passport screen export/import a JSON file

## Rules we've settled on

- **Accounts use Supabase** (project `wanderquest`, ref `faznmophcukohjnxdwgn`, region
  Europe, free plan, org "WanderQuest"). The app uses only the *publishable* key (in
  `app.js`); never put the secret key in the app. `vendor/supabase.js` is supabase-js
  2.120.1, kept in the repo so it works offline. The database setup is in
  `supabase/setup.sql`: table `user_data(user_id, data jsonb, updated_at)` and private
  bucket `photos` (files at `<user id>/<photo id>.jpg`), both owner-only via RLS.
  - Step 1 of onboarding calls `signUp`; `#/login` logs in. Passwords never touch
    localStorage.
  - The whole `state` is one JSON row per user. The device copy is shown first, then
    synced: last writer wins by `state.savedAt`. Sync bookkeeping is in
    `localStorage["wanderquest.sync"]` (`uid`, `pushedAt`, `uploaded` photo ids).
  - Log out wipes the journal and photos from the device.
  - **Email confirmation is OFF and there is no "Forgot password"**, because Supabase's
    built-in email only sends to the org's own members. To turn these on, add a custom
    SMTP sender (e.g. Resend or Brevo) in Supabase → Auth → Emails, then add a reset flow.
  - Free projects pause after a week with no activity; restore from the dashboard.

- **Wording:** never say "check in" in the app. The button is "I'm here"; everywhere else say "visited".
- **Robust to old or edited data.** Counts (`totals()`) ignore visits/memories that point at
  places or cities the app no longer has; a profile whose city is gone is sent back to the city
  step of setup instead of crashing.
- **Nothing fake.** The old Antigravity version faked landmark recognition, weather and
  ticket prices. Don't reintroduce made-up data. Visits ("I'm here") are verified by real GPS
  (within 300 m, see `CHECKIN_RADIUS_M`); unverified visits are logged with no points.
- **No in-app prices.** We decided against scraping booking sites or using paid price
  APIs. The Travel page links out to Google Flights, Skyscanner, Omio, Trainline and
  Rome2Rio with the route (and the date, where the site supports it) filled in.
- **Accessible for older users.** Base text is 18px, buttons at least 48–56px tall,
  high contrast, plain-language labels, `prefers-reduced-motion` respected.
- **Design:** clean and minimal, Bricolage Grotesque, navy ink (`--ink #172033`),
  route blue, stamp green. Pages sit on a tinted background (`--tint #eef1f6`) with white
  cards; the current tab has a dark pill. City colors (`accent` in `data.js`) are jewel tones;
  no browns, oranges or mustard. Stamps use the city's accent. Travel is two city "postcards";
  Passport has a dark cover.
- **Photos:** Unsplash only (free licence, no credit needed). Every landmark photo was
  checked by eye to show the right place. If you change one, look at it first. A place with
  no photo that clearly shows it (most bars, clubs, many stadiums) has `image: ""` and shows a
  colored tile with its type icon; never use a look-alike stock photo. Each city needs at least
  one sight with a photo (used for its hero). Place coordinates were checked against
  OpenStreetMap (Photon/Nominatim) because "I'm here" needs you within 300 m.

## Shipping a change

1. Edit the files.
2. **Bump the version tag** on the three asset links in `index.html`
   (`styles.css?v=…`, `data.js?v=…`, `app.js?v=…`). Browsers cache these hard;
   without a new tag people keep seeing the old version.
3. If you change `sw.js`, also bump its `CACHE` name.
4. Commit and push to `main` (GitHub Desktop is set up for this repo). GitHub Pages
   rebuilds in about a minute.
5. Check the live site, not just a local copy.

To preview locally: `python3 -m http.server 8000` in this folder, then open
http://localhost:8000. Location checks need HTTPS or localhost.

## Known gaps / ideas

- 52 cities: one per EU country, plus Spain (Seville, Valencia, Granada, Salamanca), France
  (Nice, Lyon, Marseille, Bordeaux), UK (Edinburgh, Manchester, Liverpool, Oxford), Germany
  (Munich, Hamburg, Cologne, Frankfurt), Italy (Milan, Venice, Naples, Bologna), Porto and
  Rotterdam. The original 12 cities also have nightlife, bars, food and stadium places now.
  Cities without a good airport of their own (Salamanca, Oxford, Rotterdam) use the nearest big
  one in `airport` (MAD, LHR, AMS) and their own 3-letter `code`. Ideas: Seville-style rounds
  for the other countries (e.g. Kraków-like second cities: Gdańsk, Warsaw, Thessaloniki, Split,
  Dubrovnik, Gothenburg, Antwerp, Ghent, Brno, Salzburg, Galway).
  Adding a city means a new entry in `data.js` (airport code, checked coords and photos, `type`
  on every place) and adding it to its country's `cities` list. Bulgaria uses the euro (2026).
- The Stride running-club CRM is a separate project still in Antigravity's folder
  (`~/.gemini/antigravity/scratch/stride-running-crm`); it will be moved over later.
