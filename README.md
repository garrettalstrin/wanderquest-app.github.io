# WanderQuest

A travel journal for people studying or travelling in Europe.

- **Explore** 8 cities and 43 landmarks, with links for trains, flights and maps.
- **Plan** the landmarks you want to see.
- **Check in** when you get there. If your phone's location puts you within 300 m, the visit is verified and earns points.
- **Passport**: city stamps, plus a photo collage of your memories. You can add a memory from anywhere, not just the listed landmarks.

Everything is saved on the device. Use "Save backup" on the Passport screen to keep a copy.

## Running it

It's a static site with no build step. Any web server works; GitHub Pages serves it as is.
Location and installing to the home screen need HTTPS, which GitHub Pages provides.

## Files

- `index.html`, `styles.css`, `app.js`: the app
- `data.js`: cities and landmarks
- `sw.js`: offline support
- `manifest.json`, `icons/`: home-screen install
