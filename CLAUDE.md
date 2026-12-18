# WanderQuest

A travel journal web app for students studying abroad in Europe, and for older adults
who want to document and collage their trips. Users plan landmarks, check in when they
get there, collect city stamps, keep a photo journal, and find trains, buses and flights.

Live site: https://zalstrin-cell.github.io/wanderquest/
Repo: https://github.com/zalstrin-cell/wanderquest (public, GitHub Pages from `main`, root)

## How it's built

Plain HTML, CSS and JavaScript. No framework, no build step, no backend.

- `index.html` – shell: tab bar (Home, Plan, Travel, Passport), bottom sheet, toast
- `app.js` – everything else: hash router, views, sheets, check-ins, journal, backup
- `data.js` – `window.WQ_DATA`: 6 countries, 8 cities, 43 landmarks (coords, points, photo).
  Each city also has `code`, `accent`, `tz`, `lang`, `phrases`, `money`, `plugs`, `sos`.
- `styles.css` – all styling; design tokens at the top of the file
- `sw.js` – service worker for offline use
- `manifest.json`, `icons/` – install to home screen

Routes: `#/welcome` (onboarding; `#/welcome/edit` to edit), `#/home` (city hub),
`#/explore`, `#/city/<id>`, `#/plan`, `#/travel[/<toCityId>]`, `#/journal`.

First run: with no profile saved, every route goes to `#/welcome`, a 4-step onboarding
(sign up → studying abroad or traveling → city + term or dates → wishlist) with a passport
card that fills in as you type. It ends on `#/home`, the city hub: same sections for every
city (check in, wishlist, checklist, phrases, good to know), styled and filled per city.
The approved design is the Claude design canvas "WanderQuest onboarding".

Data lives on the user's device only:
- `localStorage["wanderquest.v3"]` – `{ profile, wishCities, todo, plan, visits, memories, travelFrom }`.
  Wishlist places from onboarding go into `plan`.
- IndexedDB `wanderquest-photos` – photo blobs (downscaled to 1600px JPEG)
- "Save backup" / "Restore backup" on the Passport screen export/import a JSON file

## Rules we've settled on

- **Accounts are on-device for now.** Sign-up saves a profile on the phone only; the
  password is stored as a salted SHA-256 hash, never as text. Real log-ins across
  devices would need a sign-in service (e.g. Supabase or Firebase) – not set up yet.

- **Nothing fake.** The old Antigravity version faked landmark recognition, weather and
  ticket prices. Don't reintroduce made-up data. Check-ins are verified by real GPS
  (within 300 m, see `CHECKIN_RADIUS_M`); unverified visits are logged with no points.
- **No in-app prices.** We decided against scraping booking sites or using paid price
  APIs. The Travel page links out to Google Flights, Skyscanner, Omio, Trainline and
  Rome2Rio with the route (and the date, where the site supports it) filled in.
- **Accessible for older users.** Base text is 18px, buttons at least 48–56px tall,
  high contrast, plain-language labels, `prefers-reduced-motion` respected.
- **Design:** clean and minimal, Bricolage Grotesque, navy ink (`--ink #172033`),
  route blue, stamp green. The Explore screen has rotating full-screen city photos
  behind a single city dropdown grouped by country.
- **Photos:** Unsplash only (free licence, no credit needed). Every landmark photo was
  checked by eye to show the right place. If you change one, look at it first.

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
http://localhost:8000. Location check-ins need HTTPS or localhost.

## Known gaps / ideas

- Only 8 cities. Adding one means a new entry in `data.js` (with an airport code and
  checked photos) and adding it to its country's `cities` list.
- The Stride running-club CRM is a separate project still in Antigravity's folder
  (`~/.gemini/antigravity/scratch/stride-running-crm`); it will be moved over later.
