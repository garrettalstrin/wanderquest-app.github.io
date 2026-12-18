/* WanderQuest: plan landmarks, check in when you're there, keep a journal. */
(function () {
  "use strict";

  const DATA = window.WQ_DATA;
  const CITIES = DATA.cities;
  const SPOTS = {};
  Object.values(CITIES).forEach(c => c.spots.forEach(s => { SPOTS[s.id] = Object.assign({ cityId: c.id }, s); }));

  const CHECKIN_RADIUS_M = 300;
  const STORE_KEY = "wanderquest.v3";
  const INKS = ["#2f5bea", "#17845b", "#9b2c2c", "#6b3fa0", "#a85a14", "#0f6e7a", "#b0306a", "#172033"];
  const cityInk = id => INKS[Object.keys(CITIES).indexOf(id) % INKS.length];

  /* ---------------- State ---------------- */
  // plan: [spotId], visits: { spotId: { ts, verified, distance, points, memoryId } },
  // memories: [{ id, ts, title, place, cityId, spotId, caption, photoId, verified }]
  // savedAt: when this copy last changed, used to decide which copy is newer when syncing.
  const emptyState = () => ({ plan: [], visits: {}, memories: [], travelFrom: "", profile: null, wishCities: [], todo: {}, savedAt: 0 });
  let state = emptyState();

  function normalize(s) {
    s = s || {};
    const profile = s.profile ? Object.assign({}, s.profile) : null;
    if (profile) delete profile.pass; // old on-device password hash: accounts now live in Supabase
    return { plan: s.plan || [], visits: s.visits || {}, memories: s.memories || [], travelFrom: s.travelFrom || "", profile, wishCities: s.wishCities || [], todo: s.todo || {}, savedAt: s.savedAt || 0 };
  }
  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) state = normalize(JSON.parse(raw));
    } catch (e) { /* storage unavailable: start empty */ }
  }
  // Saves on this device, then (when logged in) to the account a moment later.
  function save(fromCloud) {
    if (!fromCloud) state.savedAt = Date.now();
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
    catch (e) { toast("Couldn't save on this device. Storage may be full."); }
    if (!fromCloud) scheduleSync();
  }

  /* ---------------- Photo storage (IndexedDB) ---------------- */
  let dbPromise = null;
  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open("wanderquest-photos", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("photos");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }
  async function putLocalPhoto(id, blob) {
    const d = await db();
    return new Promise((res, rej) => {
      const tx = d.transaction("photos", "readwrite");
      tx.objectStore("photos").put(blob, id);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
  }
  async function getLocalPhoto(id) {
    const d = await db();
    return new Promise((res, rej) => {
      const r = d.transaction("photos").objectStore("photos").get(id);
      r.onsuccess = () => res(r.result || null); r.onerror = () => rej(r.error);
    });
  }
  async function deleteLocalPhoto(id) {
    const d = await db();
    return new Promise(res => {
      const tx = d.transaction("photos", "readwrite");
      tx.objectStore("photos").delete(id);
      tx.oncomplete = res; tx.onerror = res;
    });
  }
  async function clearLocalPhotos() {
    const d = await db();
    return new Promise(res => {
      const tx = d.transaction("photos", "readwrite");
      tx.objectStore("photos").clear();
      tx.oncomplete = res; tx.onerror = res;
    });
  }
  // Photos are kept on the device and, when logged in, copied to the account's private storage.
  async function putPhoto(id, blob) {
    await putLocalPhoto(id, blob);
    uploadPhoto(id, blob);
  }
  async function getPhoto(id) {
    const local = await getLocalPhoto(id).catch(() => null);
    if (local) return local;
    return downloadPhoto(id);
  }
  async function deletePhoto(id) {
    await deleteLocalPhoto(id);
    removeCloudPhoto(id);
  }
  const urlCache = new Map();
  async function photoURL(id) {
    if (!id) return null;
    if (urlCache.has(id)) return urlCache.get(id);
    try {
      const blob = await getPhoto(id);
      if (!blob) return null;
      const url = URL.createObjectURL(blob);
      urlCache.set(id, url);
      return url;
    } catch (e) { return null; }
  }
  // Fill <img data-photo="id"> elements after rendering.
  function hydratePhotos(root) {
    root.querySelectorAll("img[data-photo]").forEach(async img => {
      const url = await photoURL(img.dataset.photo);
      if (url) img.src = url;
    });
  }

  async function shrinkPhoto(file, maxSide = 1600) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => {
        const i = new Image();
        i.onload = () => res(i); i.onerror = rej; i.src = url;
      });
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      c.getContext("2d").drawImage(img, 0, 0, w, h);
      return await new Promise(res => c.toBlob(b => res(b || file), "image/jpeg", 0.85));
    } finally { URL.revokeObjectURL(url); }
  }

  /* ---------------- Helpers ---------------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const fmtDate = ts => new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  const fmtDist = m => m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;

  function distanceM(lat1, lng1, lat2, lng2) {
    const R = 6371000, rad = x => x * Math.PI / 180;
    const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  const ICON = {
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
    pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s7-6.2 7-12a7 7 0 10-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="9" r="2.5"/></svg>',
    camera: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    bookmark: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h12v16l-6-4-6 4z"/></svg>'
  };

  function visitStatus(spotId) {
    const v = state.visits[spotId];
    if (v) return v.verified
      ? '<span class="status visited">Visited</span>'
      : '<span class="status unverified">Logged</span>';
    if (state.plan.includes(spotId)) return '<span class="status planned">Planned</span>';
    return `<span class="status pts">${SPOTS[spotId].points} pts</span>`;
  }

  function totals() {
    const visits = Object.values(state.visits);
    const points = visits.reduce((n, v) => n + (v.points || 0), 0);
    const verified = visits.filter(v => v.verified).length;
    const cities = new Set();
    Object.keys(state.visits).forEach(id => SPOTS[id] && cities.add(SPOTS[id].cityId));
    state.memories.forEach(m => m.cityId && cities.add(m.cityId));
    return { points, verified, cities };
  }

  /* ---------------- Stamp drawing ---------------- */
  let stampSeq = 0;
  function stampSVG(city, inked, opts = {}) {
    const id = "arc" + (++stampSeq);
    const ink = inked ? cityInk(city.id) : "#8a93a3";
    const rot = opts.rotate != null ? opts.rotate : ((city.name.length * 7) % 17) - 8;
    const label = city.name.toUpperCase();
    const sub = opts.date || (inked ? city.country.toUpperCase() : "NOT YET");
    return `
      <svg viewBox="0 0 120 120" role="img" aria-label="${esc(city.name)} ${inked ? "stamp" : "not visited yet"}">
        <g class="ink" style="color:${ink}" transform="rotate(${rot} 60 60)">
          <circle class="ring" cx="60" cy="60" r="54" stroke-width="3" ${inked ? "" : 'stroke-dasharray="4 5"'}/>
          <circle class="ring" cx="60" cy="60" r="40" stroke-width="1.5"/>
          <path id="${id}" d="M 60 60 m -47 0 a 47 47 0 1 1 94 0 a 47 47 0 1 1 -94 0" fill="none"/>
          <text font-size="${label.length > 9 ? 9.5 : 11}" letter-spacing="1.5">
            <textPath href="#${id}" startOffset="25%" text-anchor="middle">${esc(label)}</textPath>
          </text>
          <text x="60" y="64" text-anchor="middle" font-size="22">${city.flag}</text>
          <text x="60" y="84" text-anchor="middle" font-size="${sub.length > 12 ? 5.5 : 7}" letter-spacing="${sub.length > 12 ? 0.4 : 1}">${esc(sub)}</text>
        </g>
      </svg>`;
  }

  /* ---------------- Views ---------------- */
  const main = $("#main");

  function setTab(name) {
    document.querySelectorAll(".tabs a").forEach(a => {
      if (a.dataset.tab === name) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
  }

  /* Rotating city photos behind the Explore screen */
  let slideTimer = null;
  function stopSlides() { if (slideTimer) { clearInterval(slideTimer); slideTimer = null; } }
  const bigPhoto = url => url.replace(/w=\d+/, "w=1600");

  function viewExplore() {
    setTab("home");
    document.title = "WanderQuest";
    const slides = DATA.countries.flatMap(co => co.cities.map(cid => CITIES[cid]));
    const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const groups = DATA.countries.map(country => `
      <optgroup label="${country.flag} ${esc(country.name)}">
        ${country.cities.map(cid => {
          const c = CITIES[cid];
          const seen = c.spots.filter(s => state.visits[s.id]).length;
          return `<option value="${c.id}">${esc(c.name)}${seen ? ` — ${seen} of ${c.spots.length} visited` : ""}</option>`;
        }).join("")}
      </optgroup>`).join("");

    document.body.classList.add("on-photo");
    main.innerHTML = `
      <section class="explore">
        <div class="slides" aria-hidden="true">
          <div class="slide is-on"></div><div class="slide"></div>
        </div>
        <div class="explore-inner">
          <p class="brand">WanderQuest</p>
          <h1>Where to next?</h1>
          <p class="explore-lede">Choose a city to see its landmarks, plan your visits and collect stamps.</p>
          <label class="picker">
            <span class="visually-hidden">City</span>
            <select id="city-pick">
              <option value="" disabled selected>Choose a city</option>
              ${groups}
            </select>
          </label>
          <button class="btn go-city block" id="go-city" disabled>See landmarks</button>
        </div>
        <a class="slide-caption" id="slide-caption" href="#/explore"></a>
      </section>`;

    const layers = main.querySelectorAll(".slide");
    const caption = $("#slide-caption");
    let i = Math.floor(Math.random() * slides.length), front = 0;
    function show(n, instant) {
      const c = slides[n];
      const next = layers[instant ? front : 1 - front];
      next.style.backgroundImage = `url('${bigPhoto(c.spots[0].image)}')`;
      if (!instant) { layers[front].classList.remove("is-on"); next.classList.add("is-on"); front = 1 - front; }
      caption.textContent = `${c.flag} ${c.name}, ${c.country}`;
      caption.href = `#/city/${c.id}`;
      caption.setAttribute("aria-label", `Photo: ${c.name}. Open ${c.name}`);
      // warm up the next photo so the fade never shows a blank
      const after = slides[(n + 1) % slides.length];
      new Image().src = bigPhoto(after.spots[0].image);
    }
    show(i, true);
    stopSlides();
    if (!reduceMotion) slideTimer = setInterval(() => { i = (i + 1) % slides.length; show(i); }, 6000);

    const pick = $("#city-pick"), goBtn = $("#go-city");
    pick.onchange = () => {
      goBtn.disabled = !pick.value;
      if (pick.value) goBtn.textContent = `See ${CITIES[pick.value].name}`;
    };
    goBtn.onclick = () => pick.value && go(`#/city/${pick.value}`);
  }

  function viewCity(id) {
    const c = CITIES[id];
    if (!c) return go("#/explore");
    setTab("home");
    document.title = `${c.name} · WanderQuest`;
    const hero = c.spots[0] && c.spots[0].image;
    const q = encodeURIComponent;
    const links = `
      <a class="chip chip-strong" href="#/travel/${c.id}">Getting to ${esc(c.name)}</a>
      <a class="chip" href="https://www.google.com/maps/search/?api=1&query=${q(c.name + ", " + c.country)}" target="_blank" rel="noopener">Map</a>`;

    const spots = c.spots.map(s => `
      <li class="spot">
        <a class="spot-link" href="#/city/${c.id}" data-spot="${s.id}">
          <img src="${esc(s.image)}" alt="" loading="lazy">
          <div><h3>${esc(s.name)}</h3><div class="sub">${esc(s.subtitle)}</div></div>
          ${visitStatus(s.id)}
        </a>
      </li>`).join("");
    const seen = c.spots.filter(s => state.visits[s.id]).length;

    main.innerHTML = `
      <div class="city-hero" style="background-image:url('${esc(hero)}')">
        <a class="back" href="#/explore" aria-label="Back to all cities">${ICON.back}</a>
        <h1>${esc(c.name)}</h1>
        <p>${c.flag} ${esc(c.country)}${seen ? ` — ${seen} of ${c.spots.length} visited` : ""}</p>
      </div>
      <div class="links">${links}</div>
      <h2 class="section-title">Landmarks <span class="count">${c.spots.length}</span></h2>
      <ul class="spots">${spots}</ul>`;
  }

  function cityOptions(selected, placeholder) {
    return `<option value="" ${selected ? "" : "selected"}>${placeholder}</option>` + DATA.countries.map(country => `
      <optgroup label="${country.flag} ${esc(country.name)}">
        ${country.cities.map(cid => `<option value="${cid}" ${cid === selected ? "selected" : ""}>${esc(CITIES[cid].name)}</option>`).join("")}
      </optgroup>`).join("");
  }

  function travelLinks(a, b, date) {
    const slug = c => c.name.toLowerCase();
    const enc = encodeURIComponent;
    const yymmdd = date ? date.slice(2).replace(/-/g, "") : "";
    return [
      { title: "Flights", note: date ? "Opens on your date. Tap “Cheapest” to sort by price." : "Tap “Cheapest” to sort by price.", site: "Google Flights",
        href: `https://www.google.com/travel/flights?q=${enc(`Flights from ${a.name} to ${b.name}${date ? ` on ${date}` : ""} one way`)}&curr=EUR`, icon: "plane" },
      { title: "Flights", note: date ? `${a.airport} to ${b.airport} on your date` : `${a.airport} to ${b.airport}`, site: "Skyscanner",
        href: date
          ? `https://www.skyscanner.net/transport/flights/${a.airport.toLowerCase()}/${b.airport.toLowerCase()}/${yymmdd}/?adultsv2=1&cabinclass=economy&rtn=0`
          : `https://www.skyscanner.net/routes/${a.airport.toLowerCase()}/${b.airport.toLowerCase()}/${enc(slug(a))}-to-${enc(slug(b))}.html`, icon: "plane" },
      { title: "Trains and buses", note: "Often the cheapest seats", site: "Omio",
        href: `https://www.omio.com/trains/${enc(slug(a))}/${enc(slug(b))}`, icon: "bus" },
      { title: "Trains", note: "Times and tickets", site: "Trainline",
        href: `https://www.thetrainline.com/en/train-times/${enc(slug(a))}-to-${enc(slug(b))}`, icon: "train" },
      { title: "Every way to go", note: "Trains, buses and flights side by side", site: "Rome2Rio",
        href: `https://www.rome2rio.com/s/${enc(a.name)}/${enc(b.name)}`, icon: "compare" }
    ];
  }

  const TRAVEL_ICON = {
    compare: '<path d="M4 8h13l-3-3M20 16H7l3 3"/>',
    train: '<rect x="6" y="3" width="12" height="14" rx="3"/><path d="M6 11h12M9 17l-2 4M15 17l2 4"/>',
    bus: '<rect x="4" y="4" width="16" height="13" rx="2"/><path d="M4 11h16M7 17v3M17 17v3"/>',
    plane: '<path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z"/>'
  };

  const isoDay = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  let travelDate = "";

  function viewTravel(toId) {
    setTab("travel");
    document.title = "Travel · WanderQuest";
    const to = CITIES[toId] ? toId : "";
    let from = state.travelFrom && state.travelFrom !== to ? state.travelFrom : "";

    main.innerHTML = `
      <header class="page-head">
        <h1>Getting there</h1>
        <p>Pick where you're leaving from and where you're going. We'll open trusted booking sites with your trip filled in.</p>
      </header>
      <div class="route-form">
        <label class="field"><span>From</span>
          <div class="select-wrap"><select id="t-from">${cityOptions(from, "Choose a city")}</select></div>
        </label>
        <button class="swap" id="t-swap" type="button" aria-label="Swap From and To">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4v16M8 4L4 8M8 4l4 4M16 20V4M16 20l-4-4M16 20l4-4"/></svg>
        </button>
        <label class="field"><span>To</span>
          <div class="select-wrap"><select id="t-to">${cityOptions(to, "Choose a city")}</select></div>
        </label>
      </div>
      <div id="t-results"></div>`;

    const fromSel = $("#t-from"), toSel = $("#t-to"), out = $("#t-results");
    function render() {
      const a = CITIES[fromSel.value], b = CITIES[toSel.value];
      if (a) { state.travelFrom = a.id; save(); }
      if (!a || !b) {
        out.innerHTML = `<p class="fineprint" style="padding-top:18px">${!a && !b ? "Choose both cities to see your options." : !a ? "Now choose where you're leaving from." : "Now choose where you're going."}</p>`;
        return;
      }
      if (a.id === b.id) {
        out.innerHTML = `<p class="fineprint" style="padding-top:18px">From and To are the same city. Choose a different destination.</p>`;
        return;
      }
      out.innerHTML = `
        <h2 class="route-title">${a.flag} ${esc(a.name)} <span>to</span> ${b.flag} ${esc(b.name)}</h2>
        <div class="prices">
          <label class="field"><span>Date (optional)</span>
            <input type="date" id="t-date" value="${travelDate}" min="${isoDay(0)}">
          </label>
        </div>
        <ul class="travel-links" id="t-links"></ul>
        <p class="fineprint">Each site compares prices from many airlines, rail and bus companies. Sort by price there to see the cheapest first. Links open in a new tab.</p>
        <section class="tip-card">
          <h3>Not ready to book? Watch the price</h3>
          <p>Google Flights and Skyscanner can email you when the price of this trip changes. It's free; you sign in with their account.</p>
          <ul>
            <li><b>Google Flights:</b> turn on <i>Track prices</i> above the results.</li>
            <li><b>Skyscanner:</b> tap <i>Get price alerts</i> on the results page.</li>
          </ul>
        </section>
        <div class="data-tools"><a class="btn line" href="#/city/${b.id}">See ${esc(b.name)} landmarks</a></div>`;
      const list = $("#t-links", out), dateIn = $("#t-date", out);
      const paint = () => {
        list.innerHTML = travelLinks(a, b, dateIn.value).map(l => `
          <li><a href="${l.href}" target="_blank" rel="noopener">
            <span class="t-icon"><svg viewBox="0 0 24 24" aria-hidden="true">${TRAVEL_ICON[l.icon]}</svg></span>
            <span class="t-text"><strong>${esc(l.title)}</strong><small>${esc(l.note)}</small></span>
            <span class="t-site">${esc(l.site)}</span>
          </a></li>`).join("");
      };
      dateIn.onchange = () => { travelDate = dateIn.value; paint(); };
      paint();
    }
    fromSel.onchange = render;
    toSel.onchange = render;
    $("#t-swap").onclick = () => { const f = fromSel.value; fromSel.value = toSel.value; toSel.value = f; render(); };
    render();
  }

  function viewPlan() {
    setTab("plan");
    document.title = "Plan · WanderQuest";
    const home = state.profile && CITIES[state.profile.city] ? state.profile.city : null;
    const planned = state.plan.map(id => SPOTS[id]).filter(Boolean);
    // Home city first, then wishlist cities, then any other city with planned places.
    const order = [...new Set([home, ...state.wishCities, ...planned.map(s => s.cityId)].filter(id => id && CITIES[id]))];
    const visitedCount = planned.filter(s => state.visits[s.id]).length;
    const pct = planned.length ? Math.round(visitedCount / planned.length * 100) : 0;

    const cards = order.map(cid => {
      const c = CITIES[cid];
      const mine = planned.filter(s => s.cityId === cid);
      const done = mine.filter(s => state.visits[s.id]).length;
      const more = c.spots.filter(s => !state.plan.includes(s.id));
      const cpct = mine.length ? Math.round(done / mine.length * 100) : 0;
      const banner = more[0] || c.spots[0]; // a photo that isn't already one of the tiles
      return `
        <section class="pcity" style="--acc:${c.accent}">
          <a class="pcity-banner" href="#/city/${c.id}">
            ${banner ? `<img src="${esc(banner.image)}" alt="" loading="lazy">` : ""}
            <span class="pcity-text">
              <small>${cid === home ? "Your city" : `${c.flag} ${esc(c.country)}`}</small>
              <strong>${esc(c.name)}</strong>
              <span>${mine.length ? `${done} of ${mine.length} visited` : "Nothing planned yet"}</span>
            </span>
            <span class="pbar pbar-light" aria-hidden="true"><i style="width:${cpct}%"></i></span>
          </a>
          ${mine.length ? `<div class="hplaces pgrid">${mine.map(sp => `
            <button class="hplace" data-spot="${sp.id}">
              <img src="${esc(sp.image)}" alt="" loading="lazy">
              <span>${esc(sp.name)}</span>
              ${state.visits[sp.id] ? `<i class="hplace-done">${ICON.check}<b class="visually-hidden">Visited</b></i>` : ""}
            </button>`).join("")}</div>` : ""}
          ${more.length || (cid !== home && home) ? `
            <div class="psub-row">
              <h3 class="psub">${more.length ? `${mine.length ? "More" : "Ideas"} in ${esc(c.name)}` : ""}</h3>
              ${cid !== home && home ? `<a class="hplan" href="#/travel/${c.id}" data-from="${home}">Plan trip</a>` : ""}
            </div>` : ""}
          ${more.length ? `
            <div class="psugg">${more.map(sp => `
              <button class="psugg-item" data-add="${sp.id}" aria-label="Add ${esc(sp.name)} to your plan">
                <img src="${esc(sp.image)}" alt="" loading="lazy">
                <span>${esc(sp.name)}</span>
                <b class="psugg-add">${ICON.plus} Add</b>
              </button>`).join("")}</div>` : ""}
        </section>`;
    }).join("");

    main.innerHTML = `
      <div class="plan">
        <header class="plan-head">
          <h1>Your plan</h1>
          <div class="plan-stats">
            <div><b>${planned.length}</b><span>${planned.length === 1 ? "place" : "places"}</span></div>
            <div><b>${order.length}</b><span>${order.length === 1 ? "city" : "cities"}</span></div>
            <div><b>${visitedCount}</b><span>visited</span></div>
          </div>
          ${planned.length ? `<div class="pbar" role="img" aria-label="${pct}% of planned places visited"><i style="width:${pct}%"></i></div>` : ""}
        </header>
        ${cards}
        <a class="padd-city" href="#/explore"><span class="hplace-plus">${ICON.plus}</span>Add another city</a>
      </div>`;

    main.querySelectorAll("[data-add]").forEach(b => b.onclick = () => {
      const id = b.dataset.add;
      if (!state.plan.includes(id)) state.plan.push(id);
      save(); viewPlan();
      toast(`${SPOTS[id].name} added to your plan`);
    });
    main.querySelectorAll("[data-from]").forEach(a => a.addEventListener("click", () => { state.travelFrom = a.dataset.from; save(); }));
  }

  function viewJournal() {
    setTab("journal");
    document.title = "Passport · WanderQuest";
    const t = totals();
    const stamps = Object.values(CITIES).map(c => {
      const inked = t.cities.has(c.id);
      return `<a class="stamp ${inked ? "" : "empty-stamp"}" href="#/city/${c.id}" aria-label="${esc(c.name)}${inked ? ", visited" : ", not visited yet"}">${stampSVG(c, inked)}</a>`;
    }).join("");

    const mems = [...state.memories].sort((a, b) => b.ts - a.ts);
    const tiles = mems.map((m, i) => {
      const size = i % 5 === 0 ? "wide" : i % 3 === 1 ? "tall" : "";
      const where = [m.place, m.cityId && CITIES[m.cityId] ? CITIES[m.cityId].name : ""].filter(Boolean).join(", ");
      const cap = `<span class="cap">${esc(m.title)}<small>${esc(fmtDate(m.ts))}${where && where !== m.title ? " — " + esc(where) : ""}</small></span>`;
      const tick = m.verified ? `<span class="tick" aria-label="Verified visit">${ICON.check}</span>` : "";
      return m.photoId
        ? `<button class="tile ${size}" data-memory="${m.id}"><img data-photo="${m.photoId}" alt="">${tick}${cap}</button>`
        : `<button class="tile no-photo ${size}" data-memory="${m.id}">${tick}${cap}</button>`;
    }).join("");

    main.innerHTML = `
      <header class="page-head">
        <h1>Passport</h1>
        <p>Your stamps, photos and notes from the road.</p>
      </header>
      <div class="tally">
        <div><b>${t.cities.size}</b><span>${t.cities.size === 1 ? "city" : "cities"}</span></div>
        <div><b>${t.verified}</b><span>verified visits</span></div>
        <div><b>${t.points}</b><span>points</span></div>
      </div>
      <h2 class="section-title">Stamps</h2>
      <div class="stamps">${stamps}</div>
      <h2 class="section-title">Journal <span class="count">${mems.length || ""}</span></h2>
      <div class="head-actions" style="padding-top:0;padding-bottom:12px">
        <button class="btn primary block" id="add-memory">${ICON.plus.replace('aria-hidden="true"', 'aria-hidden="true" style="width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round"')} Add a memory</button>
      </div>
      ${mems.length ? `<div class="collage">${tiles}</div>` : `
        <div class="empty" style="margin-top:4px">
          <strong>Your journal is empty</strong>
          Add a memory from anywhere — a café, a view, a train ride. Checking in at a landmark adds one too.
        </div>`}
      <h2 class="section-title">Your account</h2>
      ${user ? `
        <p class="fineprint">Logged in as <b>${esc(user.email)}</b>. Your journal and photos are saved to your account, so you can log in on another phone.</p>
        <p class="fineprint sync-line" id="sync-line">${syncText()}</p>
        <div class="data-tools">
          <button class="btn line" id="change-pw">Change password</button>
          <button class="btn line" id="log-out">Log out</button>
        </div>` : `
        <p class="fineprint">Your journal is only on this phone. Create an account to keep it safe and use it on another phone.</p>
        <div class="data-tools">
          <button class="btn primary" id="make-account">Create account</button>
          <a class="btn line" href="#/login">Log in</a>
        </div>`}
      <h2 class="section-title">Backup file</h2>
      <p class="fineprint">Save a copy of your journal and photos as a file you keep.</p>
      <div class="data-tools">
        <button class="btn line" id="export">Save backup</button>
        <label class="btn line" style="position:relative">Restore backup<input type="file" accept="application/json,.json" id="import" class="visually-hidden"></label>
      </div>`;

    hydratePhotos(main);
    $("#add-memory").onclick = () => openMemoryEditor();
    $("#export").onclick = exportBackup;
    $("#import").onchange = e => e.target.files[0] && importBackup(e.target.files[0]);
    const on = (id, fn) => { const el = $("#" + id); if (el) el.onclick = fn; };
    on("change-pw", openChangePassword);
    on("log-out", logOut);
    on("make-account", openCreateAccount);
  }

  /* ---------------- Accounts & sync (Supabase) ---------------- */
  // The publishable key is meant to be public. Row-level security in the database
  // (supabase/setup.sql) lets each person read and write only their own journal and photos.
  const SUPABASE_URL = "https://faznmophcukohjnxdwgn.supabase.co";
  const SUPABASE_KEY = "sb_publishable_oWewg_Oe25t3hulGGIQItA_WMsyMLMC";
  const SYNC_KEY = "wanderquest.sync"; // { uid, pushedAt, uploaded: [photoId] }
  const sbc = window.supabase && window.supabase.createClient
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: "wanderquest.auth" } })
    : null;
  let user = null;
  let syncStatus = "idle"; // idle | saving | saved | offline
  let syncMeta = { uid: null, pushedAt: 0, uploaded: [] };
  try { syncMeta = Object.assign(syncMeta, JSON.parse(localStorage.getItem(SYNC_KEY) || "{}")); } catch (e) { /* keep defaults */ }
  const saveSyncMeta = () => { try { localStorage.setItem(SYNC_KEY, JSON.stringify(syncMeta)); } catch (e) { /* ignore */ } };
  const photoPath = id => `${user.id}/${id}.jpg`;
  const unsynced = () => (syncMeta.pushedAt || 0) < (state.savedAt || 0);

  function syncText() {
    if (syncStatus === "saving") return "Saving to your account…";
    if (syncStatus === "offline" || unsynced()) return "Not saved to your account yet. It will save when you're back online.";
    return "Everything is saved to your account.";
  }
  function setSyncStatus(s) {
    syncStatus = s;
    const el = $("#sync-line"); if (el) el.textContent = syncText();
  }

  function authMessage(err) {
    const m = String((err && err.message) || err || "").toLowerCase();
    if (/already registered|already exists/.test(m)) return "There's already an account with this email. Log in instead.";
    if (/invalid login|invalid credentials/.test(m)) return "That email and password don't match. Check them and try again.";
    if (/password/.test(m) && /(weak|short|at least|characters)/.test(m)) return "Choose a longer password, at least 8 characters.";
    if (/email/.test(m) && /invalid/.test(m)) return "Check the email address. It doesn't look right.";
    if (/rate|too many/.test(m)) return "Too many tries. Wait a minute, then try again.";
    if (!navigator.onLine || /fetch|network|failed to/.test(m)) return "Couldn't reach WanderQuest. Check your connection and try again.";
    return "Something went wrong. Try again in a moment.";
  }

  let syncTimer = null, syncing = false, syncAgain = false;
  function scheduleSync() {
    if (!user || !sbc) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(pushState, 1200);
  }
  async function pushState() {
    if (!user || !sbc || !state.profile) return;
    if (syncing) { syncAgain = true; return; }
    syncing = true; setSyncStatus("saving");
    const at = state.savedAt;
    try {
      const { error } = await sbc.from("user_data").upsert({ user_id: user.id, data: state, updated_at: new Date().toISOString() });
      if (error) throw error;
      syncMeta.pushedAt = at; saveSyncMeta();
      setSyncStatus("saved");
    } catch (e) { setSyncStatus("offline"); }
    finally {
      syncing = false;
      if (syncAgain) { syncAgain = false; pushState(); }
    }
  }
  async function pullRemote() {
    const { data, error } = await sbc.from("user_data").select("data").eq("user_id", user.id).maybeSingle();
    if (error) throw error;
    return data && data.data && data.data.profile ? data.data : null;
  }
  function applyRemote(remote) {
    state = normalize(remote);
    urlCache.clear();
    save(true);
    syncMeta.pushedAt = state.savedAt; saveSyncMeta();
  }
  async function wipeLocal() {
    state = emptyState();
    try { localStorage.removeItem(STORE_KEY); } catch (e) { /* ignore */ }
    await clearLocalPhotos().catch(() => {});
    urlCache.forEach(u => URL.revokeObjectURL(u)); urlCache.clear();
    syncMeta = { uid: null, pushedAt: 0, uploaded: [] }; saveSyncMeta();
  }

  async function uploadPhoto(id, blob) {
    if (!user || !sbc || !blob) return false;
    try {
      const { error } = await sbc.storage.from("photos").upload(photoPath(id), blob, { upsert: true, contentType: blob.type || "image/jpeg" });
      if (error) throw error;
      if (!syncMeta.uploaded.includes(id)) { syncMeta.uploaded.push(id); saveSyncMeta(); }
      return true;
    } catch (e) { return false; }
  }
  async function downloadPhoto(id) {
    if (!user || !sbc) return null;
    try {
      const { data, error } = await sbc.storage.from("photos").download(photoPath(id));
      if (error || !data) return null;
      await putLocalPhoto(id, data).catch(() => {});
      if (!syncMeta.uploaded.includes(id)) { syncMeta.uploaded.push(id); saveSyncMeta(); }
      return data;
    } catch (e) { return null; }
  }
  function removeCloudPhoto(id) {
    syncMeta.uploaded = syncMeta.uploaded.filter(x => x !== id); saveSyncMeta();
    if (user && sbc) sbc.storage.from("photos").remove([photoPath(id)]).catch(() => {});
  }
  // Copies any photos that were taken offline or before the account existed.
  let uploadingAll = null;
  function uploadPendingPhotos() {
    if (!user || !sbc) return Promise.resolve();
    if (uploadingAll) return uploadingAll;
    uploadingAll = (async () => {
      for (const m of state.memories) {
        if (!m.photoId || syncMeta.uploaded.includes(m.photoId)) continue;
        const blob = await getLocalPhoto(m.photoId).catch(() => null);
        if (blob) await uploadPhoto(m.photoId, blob);
      }
    })().finally(() => { uploadingAll = null; });
    return uploadingAll;
  }
  const photosPending = () => state.memories.some(m => m.photoId && !syncMeta.uploaded.includes(m.photoId));

  // After logging in or signing up: decide whose journal this device should show.
  // Returns "home" when there's a journal to show, "onboard" when the account has none yet.
  async function adoptAccount() {
    const remote = await pullRemote();
    if (syncMeta.uid && syncMeta.uid !== user.id) {
      await wipeLocal(); // someone else's journal was on this device
    } else if (!syncMeta.uid && state.profile && remote) {
      if (!confirm("This phone has a journal that isn't in your account. Replace it with the journal saved in your account?")) {
        await sbc.auth.signOut({ scope: "local" }).catch(() => {});
        user = null;
        return "cancel";
      }
      await wipeLocal();
    }
    syncMeta.uid = user.id; saveSyncMeta();
    if (remote) { applyRemote(remote); return "home"; }
    if (state.profile) { await pushState(); uploadPendingPhotos(); return "home"; }
    return "onboard";
  }

  // On start: show this device's copy right away, then bring it up to date with the account.
  async function startCloud() {
    if (!sbc) return;
    let session = null;
    try { session = (await sbc.auth.getSession()).data.session; } catch (e) { /* offline */ }
    if (!session) return;
    user = session.user;
    try {
      if (syncMeta.uid !== user.id) {
        const next = await adoptAccount();
        if (next !== "cancel") go(next === "home" ? "#/home" : "#/welcome");
        return;
      }
      const remote = await pullRemote();
      if (remote && (remote.savedAt || 0) > (state.savedAt || 0)) {
        const busy = !sheet.hidden || draft;
        applyRemote(remote);
        if (!busy) rerender();
      } else if (state.profile && (unsynced() || !remote)) {
        await pushState();
      } else setSyncStatus("saved");
      uploadPendingPhotos();
    } catch (e) { setSyncStatus("offline"); }
  }
  window.addEventListener("online", () => { if (user) { if (unsynced()) pushState(); uploadPendingPhotos(); } });

  async function logOut() {
    if (unsynced()) await pushState();
    if (photosPending()) { toast("Saving photos to your account…"); await uploadPendingPhotos(); }
    const risky = unsynced() || photosPending();
    const msg = risky
      ? "Some changes haven't reached your account yet because you're offline. If you log out now, they'll be lost. Log out anyway?"
      : "Log out? Your journal stays in your account. It will be removed from this phone until you log in again.";
    if (!confirm(msg)) return;
    await sbc.auth.signOut({ scope: "local" }).catch(() => {});
    user = null;
    await wipeLocal();
    go("#/welcome");
    toast("Logged out");
  }

  function passwordField(id, auto) {
    return `<div class="pw-wrap"><input id="${id}" type="password" autocomplete="${auto}" minlength="8"><button type="button" data-show="${id}">Show</button></div>`;
  }
  function bindShowButtons(root) {
    root.querySelectorAll("[data-show]").forEach(b => b.onclick = () => {
      const i = $("#" + b.dataset.show, root); const show = i.type === "password";
      i.type = show ? "text" : "password"; b.textContent = show ? "Hide" : "Show";
    });
  }

  function openChangePassword() {
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">Change password</h2>
      <form class="acct-form" id="pw-form">
        <div class="ofield"><label for="np">New password</label>${passwordField("np", "new-password")}<span class="ohint">8+ characters</span></div>
        <p class="form-err" id="np-err" role="alert"></p>
        <button class="btn primary block" type="submit">Save password</button>
      </form>`, body => {
      bindShowButtons(body);
      $("#pw-form", body).onsubmit = async e => {
        e.preventDefault();
        const pw = $("#np", body).value, err = $("#np-err", body), btn = e.target.querySelector("button[type=submit]");
        if (pw.length < 8) { err.textContent = "Use at least 8 characters."; return; }
        btn.disabled = true; err.textContent = "";
        const { error } = await sbc.auth.updateUser({ password: pw }).catch(x => ({ error: x }));
        btn.disabled = false;
        if (error) { err.textContent = /different from the old/i.test(error.message || "") ? "That's your current password. Choose a new one." : authMessage(error); return; }
        closeSheet(); toast("Password changed");
      };
    });
  }

  // For journals made before accounts existed: create an account and copy the journal into it.
  function openCreateAccount() {
    const p = state.profile || {};
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">Create account</h2>
      <p class="lede" style="margin-bottom:16px">Your journal and photos will be copied to your account.</p>
      <form class="acct-form" id="ca-form">
        <label class="ofield">Email<input id="ca-email" type="email" inputmode="email" autocomplete="email" value="${esc(p.email || "")}"></label>
        <div class="ofield"><label for="ca-pw">Password</label>${passwordField("ca-pw", "new-password")}<span class="ohint">8+ characters</span></div>
        <p class="form-err" id="ca-err" role="alert"></p>
        <button class="btn primary block" type="submit">Create account</button>
      </form>`, body => {
      bindShowButtons(body);
      $("#ca-form", body).onsubmit = async e => {
        e.preventDefault();
        const email = $("#ca-email", body).value.trim(), pw = $("#ca-pw", body).value;
        const err = $("#ca-err", body), btn = e.target.querySelector("button[type=submit]");
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { err.textContent = "Check the email address. It doesn't look right."; return; }
        if (pw.length < 8) { err.textContent = "Use at least 8 characters for the password."; return; }
        btn.disabled = true; btn.textContent = "Creating account…"; err.textContent = "";
        try {
          const { data, error } = await sbc.auth.signUp({ email, password: pw, options: { data: { first: p.first || "", last: p.last || "" } } });
          if (error) throw error;
          if (!data.session) throw new Error("no session");
          user = data.user;
          state.profile.email = email;
          syncMeta.uid = user.id; syncMeta.uploaded = []; saveSyncMeta();
          save();
          await pushState(); uploadPendingPhotos();
          closeSheet(); rerender(); toast("Account created. Your journal is saved.");
        } catch (x) {
          err.textContent = authMessage(x);
          btn.disabled = false; btn.textContent = "Create account";
        }
      };
    });
  }

  /* ---------------- Log in ---------------- */
  function viewLogin() {
    document.body.classList.add("onboarding");
    document.title = "Log in · WanderQuest";
    main.innerHTML = `
      <div class="onb">
        <div class="onb-head"><button class="onb-back" id="l-back" aria-label="Back">${ICON.back}</button></div>
        <form class="onb-form" id="l-form" novalidate>
          <div class="onb-body">
            <h1>Log in</h1>
            <label class="ofield">Email<input id="l-email" type="email" inputmode="email" autocomplete="email"></label>
            <div class="ofield"><label for="l-pw">Password</label>${passwordField("l-pw", "current-password")}</div>
            <p class="form-err" id="l-err" role="alert"></p>
            <p class="onb-note">New to WanderQuest? <a href="#/welcome">Create your passport</a></p>
          </div>
          <div class="onb-foot"><button class="btn primary block" id="l-go" type="submit">Log in</button></div>
        </form>
      </div>`;
    bindShowButtons(main);
    $("#l-back").onclick = () => go(state.profile ? "#/journal" : "#/welcome");
    $("#l-form").onsubmit = async e => {
      e.preventDefault();
      const email = $("#l-email").value.trim(), pw = $("#l-pw").value, err = $("#l-err"), btn = $("#l-go");
      if (!email || !pw) { err.textContent = "Enter your email and password."; return; }
      if (!sbc) { err.textContent = authMessage("network"); return; }
      btn.disabled = true; btn.textContent = "Logging in…"; err.textContent = "";
      try {
        const { data, error } = await sbc.auth.signInWithPassword({ email, password: pw });
        if (error) throw error;
        user = data.user;
        const next = await adoptAccount();
        if (next === "cancel") { btn.disabled = false; btn.textContent = "Log in"; return; }
        if (next === "home") { go("#/home"); toast(`Welcome back, ${state.profile.first}`); return; }
        // Account exists but setup was never finished: continue from step 2.
        const meta = user.user_metadata || {};
        startOnboarding(false);
        Object.assign(draft, { first: meta.first || "", last: meta.last || "", age: meta.age ? String(meta.age) : "", email: user.email });
        onbStep = draftValid(0) ? 1 : 0;
        go("#/welcome");
      } catch (x) {
        err.textContent = authMessage(x);
        btn.disabled = false; btn.textContent = "Log in";
      }
    };
  }


  /* ---------------- Onboarding ---------------- */
  // Step 1 creates the account in Supabase. The password goes only to Supabase, never into the app's storage.
  const ONB_STEPS = ["signup", "type", "destination", "wishlist"];
  let draft = null;
  let onbStep = 0;
  const CITY_LIST = DATA.countries.flatMap(co => co.cities.map(id => CITIES[id]));
  const countryOf = cityId => DATA.countries.find(co => co.cities.includes(cityId));
  // A new account is made at step 1 unless someone is already logged in or is editing an older on-device journal.
  const needsAccount = () => !user && !draft.editing;

  function startOnboarding(editing) {
    const p = state.profile;
    const meta = (user && user.user_metadata) || {};
    draft = p ? { ...p, pw: "", editing: !!editing, wishCities: [...state.wishCities], places: [...state.plan] }
              : { first: meta.first || "", last: meta.last || "", email: user ? user.email : "", pw: "", age: meta.age ? String(meta.age) : "", mode: null, city: null, tripFrom: "", tripTo: "", editing: false, wishCities: [], places: [], query: "" };
    draft.query = "";
    onbStep = 0;
  }

  function draftValid(i) {
    const d = draft;
    if (i === 0) {
      const age = parseInt(d.age, 10);
      const pwOk = needsAccount() ? d.pw.length >= 8 : true;
      const emailOk = user ? true : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email.trim());
      return !!(d.first.trim() && d.last.trim() && emailOk && pwOk && age >= 13 && age <= 110);
    }
    if (i === 1) return !!d.mode;
    if (i === 2) return !!d.city;
    return true;
  }

  function passportCard() {
    const d = draft;
    const name = [d.first.trim(), d.last.trim()].filter(Boolean).join(" ");
    const initials = ((d.first.trim()[0] || "") + (d.last.trim()[0] || "")).toUpperCase() || "WQ";
    const age = parseInt(d.age, 10);
    const bits = [];
    if (age >= 13 && age <= 110) bits.push("Age " + age);
    if (d.mode) bits.push(d.mode === "study" ? "Student abroad" : "Traveler");
    if (d.city) bits.push(CITIES[d.city].name);
    return `
      <svg class="pcard-rings" viewBox="0 0 260 260" aria-hidden="true"><circle cx="130" cy="130" r="120"/><circle cx="130" cy="130" r="92"/><circle cx="130" cy="130" r="64"/><path d="M10 130h240M130 10v240M45 45l170 170M215 45L45 215"/></svg>
      <div class="pcard-top">WANDERQUEST PASSPORT</div>
      <div class="pcard-row">
        <div class="pcard-initials">${esc(initials)}</div>
        <div class="pcard-text">
          <div class="pcard-name${name ? "" : " is-empty"}">${esc(name || "Your name")}</div>
          <div class="pcard-meta">${esc(bits.join("  ·  "))}</div>
        </div>
      </div>`;
  }
  function refreshCard() {
    const card = $("#pcard"); if (card) card.innerHTML = passportCard();
    const btn = $("#onb-next"); if (btn) btn.disabled = !draftValid(onbStep);
  }

  function viewOnboarding() {
    if (!draft) startOnboarding(false);
    document.body.classList.add("onboarding");
    document.title = "Welcome · WanderQuest";
    const d = draft, step = ONB_STEPS[onbStep];
    const bars = ONB_STEPS.map((_, i) => `<span class="${i <= onbStep ? "on" : ""}"></span>`).join("");
    const head = onbStep > 0
      ? `<button class="onb-back" id="onb-back" aria-label="Back">${ICON.back}</button>`
      : (d.editing ? `<button class="onb-back" id="onb-cancel" aria-label="Cancel editing">${ICON.back}</button>` : `<span class="onb-brand">WanderQuest</span>`);
    let body = "";

    if (step === "signup") {
      body = `
        <h1>${d.editing ? "Your passport" : "Create your passport"}</h1>
        <div class="onb-grid2">
          <label class="ofield">First name<input id="f-first" autocomplete="given-name" value="${esc(d.first)}"></label>
          <label class="ofield">Last name<input id="f-last" autocomplete="family-name" value="${esc(d.last)}"></label>
        </div>
        ${user ? `<p class="onb-note">Logged in as <b>${esc(user.email)}</b></p>`
          : `<label class="ofield">Email<input id="f-email" type="email" inputmode="email" autocomplete="email" value="${esc(d.email)}"></label>`}
        ${needsAccount() ? `
        <div class="ofield">
          <label for="f-pw">Password</label>
          <div class="pw-wrap">
            <input id="f-pw" type="password" autocomplete="new-password" value="${esc(d.pw)}">
            <button type="button" id="f-pw-show">Show</button>
          </div>
          <span class="ohint${d.pw.length >= 8 ? " ok" : ""}" id="f-pw-hint">${d.pw.length >= 8 ? "Looks good" : "8+ characters"}</span>
        </div>` : ""}
        <label class="ofield ofield-age">Age<input id="f-age" type="number" inputmode="numeric" min="13" max="110" value="${esc(d.age)}"></label>
        <p class="form-err" id="onb-err" role="alert"></p>
        ${needsAccount() ? `<p class="onb-note">Already have an account? <a href="#/login">Log in</a></p>` : ""}`;
    } else if (step === "type") {
      const opt = (id, title, text, icon) => `
        <button class="onb-choice${d.mode === id ? " is-on" : ""}" data-mode="${id}" aria-pressed="${d.mode === id}">
          <span class="oc-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icon}"/></svg></span>
          <span class="oc-text"><strong>${title}</strong><span>${text}</span></span>
          <span class="oc-tick">${ICON.check}</span>
        </button>`;
      body = `<h1>Studying or traveling?</h1>
        ${opt("study", "Studying abroad", "A semester or year abroad", "M2 9l10-5 10 5-10 5zM6 11v5c3 2.5 9 2.5 12 0v-5M22 9v6")}
        ${opt("travel", "Traveling", "A trip or getaway", "M4 8h16v11H4zM9 8V5h6v3M4 13h16")}`;
    } else if (step === "destination") {
      const q = (d.query || "").trim().toLowerCase();
      if (!d.country && d.city) d.country = countryOf(d.city).id;
      const country = DATA.countries.find(co => co.id === d.country);
      const list = q ? CITY_LIST.filter(c => (c.name + " " + c.country).toLowerCase().includes(q))
                     : country ? country.cities.map(id => CITIES[id]) : [];
      const listTitle = q ? (list.length ? "Matching cities" : "") : country ? `Cities in ${country.name}` : "";
      body = `<h1>${d.mode === "travel" ? "Where to?" : "Where are you studying?"}</h1>
        <label class="osearch"><span class="visually-hidden">Search cities</span>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
          <input id="f-q" type="search" value="${esc(d.query || "")}" placeholder="Search cities" autocomplete="off"></label>
        <div class="ofield">
          <label for="f-country">Or choose a country</label>
          <div class="select-wrap"><select id="f-country" class="oselect">
            <option value="">Choose a country</option>
            ${DATA.countries.map(co => `<option value="${co.id}" ${d.country === co.id ? "selected" : ""}>${co.flag} ${esc(co.name)}</option>`).join("")}
          </select></div>
        </div>
        ${listTitle ? `<h2>${esc(listTitle)}</h2>` : ""}
        <div class="ocities" id="ocities">
          ${list.map(c => `<button class="ocity${d.city === c.id ? " is-on" : ""}" data-city="${c.id}" aria-pressed="${d.city === c.id}" style="--acc:${c.accent}">
            <span class="ocode">${c.code}</span><span class="otext"><strong>${esc(c.name)}</strong><span>${esc(c.country)}</span></span></button>`).join("")
            || (q ? `<p class="onb-note">No cities match “${esc(d.query.trim())}”. Try another spelling, or choose a country.</p>` : "")}
        </div>
        ${d.city && d.mode === "travel" ? `<div class="onb-grid2"><label class="ofield">Arriving<input id="f-from" type="date" value="${esc(d.tripFrom)}"></label><label class="ofield">Leaving<input id="f-to" type="date" value="${esc(d.tripTo)}"></label></div>` : ""}`;
    } else {
      const c = CITIES[d.city];
      body = `<h1>Your wishlist</h1>
        <h2>In ${esc(c.name)}</h2>
        <div class="ochips">${c.spots.map(sp => { const on = d.places.includes(sp.id); return `<button class="ochip${on ? " is-on" : ""}" data-place="${sp.id}" aria-pressed="${on}">${on ? ICON.check : ICON.plus}${esc(sp.name)}</button>`; }).join("")}</div>
        <h2>Other cities</h2>
        <div class="otiles">${CITY_LIST.filter(x => x.id !== c.id).map(x => { const on = d.wishCities.includes(x.id); return `<button class="otile${on ? " is-on" : ""}" data-wish="${x.id}" aria-pressed="${on}" style="--acc:${x.accent}"><span class="ot-ring">${ICON.check}</span><strong>${esc(x.name)}</strong><span>${esc(x.country)}</span></button>`; }).join("")}</div>`;
    }

    const nextLabel = step === "signup" ? (needsAccount() ? "Create account" : "Continue") :step === "wishlist" ? (d.wishCities.length || d.places.length ? "Done" : "Skip for now") : "Continue";
    main.innerHTML = `
      <div class="onb">
        <div class="onb-head">${head}<div class="onb-bars" aria-hidden="true">${bars}</div><span class="onb-step">Step ${onbStep + 1} of 4</span></div>
        <div class="pcard" id="pcard">${passportCard()}</div>
        <div class="onb-body">${body}</div>
        <div class="onb-foot"><button class="btn primary block" id="onb-next" ${draftValid(onbStep) ? "" : "disabled"}>${nextLabel}</button></div>
      </div>`;
    bindOnboarding();
  }

  function bindOnboarding() {
    const d = draft;
    const on = (id, ev, fn) => { const el = $("#" + id); if (el) el.addEventListener(ev, fn); };
    on("onb-back", "click", () => { onbStep--; viewOnboarding(); });
    on("onb-cancel", "click", () => { draft = null; go("#/home"); });
    [["f-first", "first"], ["f-last", "last"], ["f-email", "email"], ["f-age", "age"], ["f-from", "tripFrom"], ["f-to", "tripTo"]]
      .forEach(([id, key]) => on(id, "input", e => { d[key] = e.target.value; refreshCard(); }));
    on("f-pw", "input", e => {
      d.pw = e.target.value; refreshCard();
      const hint = $("#f-pw-hint"); const ok = d.pw.length >= 8;
      hint.textContent = ok ? "Looks good" : "8+ characters"; hint.classList.toggle("ok", ok);
    });
    on("f-pw-show", "click", e => { const i = $("#f-pw"); const show = i.type === "password"; i.type = show ? "text" : "password"; e.target.textContent = show ? "Hide" : "Show"; });
    on("f-q", "input", e => {
      d.query = e.target.value; const pos = e.target.selectionStart;
      viewOnboarding(); const q = $("#f-q"); q.focus(); q.setSelectionRange(pos, pos);
    });
    main.querySelectorAll("[data-mode]").forEach(b => b.onclick = () => { d.mode = b.dataset.mode; viewOnboarding(); });
    const pickCity = id => {
      if (d.city !== id) { d.places = d.places.filter(p => SPOTS[p] && SPOTS[p].cityId === id); }
      d.city = id; d.country = countryOf(id).id; d.query = "";
      d.wishCities = d.wishCities.filter(x => x !== d.city);
      viewOnboarding();
    };
    main.querySelectorAll("[data-city]").forEach(b => b.onclick = () => pickCity(b.dataset.city));
    on("f-country", "change", e => {
      d.country = e.target.value || null; d.query = "";
      const co = DATA.countries.find(x => x.id === d.country);
      if (co && co.cities.length === 1) return pickCity(co.cities[0]); // only one city: choose it
      if (d.city && (!co || !co.cities.includes(d.city))) d.city = null;
      viewOnboarding();
      const sel = $("#f-country"); if (sel) sel.focus();
    });
    main.querySelectorAll("[data-place]").forEach(b => b.onclick = () => { const id = b.dataset.place; d.places = d.places.includes(id) ? d.places.filter(x => x !== id) : [...d.places, id]; viewOnboarding(); });
    main.querySelectorAll("[data-wish]").forEach(b => b.onclick = () => { const id = b.dataset.wish; d.wishCities = d.wishCities.includes(id) ? d.wishCities.filter(x => x !== id) : [...d.wishCities, id]; viewOnboarding(); });
    on("onb-next", "click", async e => {
      if (!draftValid(onbStep)) return;
      if (ONB_STEPS[onbStep] === "signup" && needsAccount()) {
        const ok = await createAccount(e.currentTarget);
        if (!ok) return;
      }
      if (onbStep < ONB_STEPS.length - 1) { onbStep++; viewOnboarding(); window.scrollTo(0, 0); return; }
      await finishOnboarding();
    });
  }

  async function createAccount(btn) {
    const d = draft, err = $("#onb-err");
    if (!sbc) { err.textContent = authMessage("network"); return false; }
    btn.disabled = true; btn.textContent = "Creating account…"; err.textContent = "";
    try {
      const { data, error } = await sbc.auth.signUp({
        email: d.email.trim(), password: d.pw,
        options: { data: { first: d.first.trim(), last: d.last.trim(), age: parseInt(d.age, 10) } }
      });
      if (error) throw error;
      if (!data.session) throw new Error("no session");
      user = data.user;
      d.pw = "";
      // A fresh account: anything on this device from before is carried into it.
      if (syncMeta.uid && syncMeta.uid !== user.id) await wipeLocal();
      syncMeta.uid = user.id; syncMeta.uploaded = []; saveSyncMeta();
      return true;
    } catch (x) {
      err.textContent = authMessage(x);
      if (/already/.test(err.textContent)) err.innerHTML = `${esc(err.textContent.replace(" Log in instead.", ""))} <a href="#/login">Log in instead</a>`;
      btn.disabled = false; btn.textContent = "Create account";
      return false;
    }
  }

  async function finishOnboarding() {
    const d = draft;
    const prev = state.profile || {};
    state.profile = {
      first: d.first.trim(), last: d.last.trim(), email: user ? user.email : d.email.trim(), age: parseInt(d.age, 10),
      mode: d.mode, city: d.city,
      tripFrom: d.mode === "travel" ? d.tripFrom : "", tripTo: d.mode === "travel" ? d.tripTo : "",
      createdAt: prev.createdAt || Date.now()
    };
    state.wishCities = d.wishCities;
    // places picked here join the plan; keep anything planned elsewhere
    const otherCityPlans = state.plan.filter(id => SPOTS[id] && SPOTS[id].cityId !== d.city);
    state.plan = [...new Set([...otherCityPlans, ...d.places])];
    if (!state.travelFrom) state.travelFrom = d.city;
    save();
    const editing = d.editing;
    draft = null;
    document.body.classList.remove("onboarding");
    go("#/home");
    toast(editing ? "Saved" : `Welcome to WanderQuest, ${state.profile.first}`);
  }

  /* ---------------- City hub (Home) ---------------- */
  const shortDay = iso => new Date(iso + "T12:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });

  function viewHome() {
    const p = state.profile;
    if (!p || !CITIES[p.city]) return go("#/welcome");
    setTab("home");
    const c = CITIES[p.city];
    document.title = `${c.name} · WanderQuest`;
    const initials = ((p.first[0] || "") + (p.last[0] || "")).toUpperCase();
    const modeTag = p.mode === "study" ? "Studying abroad"
      : (p.tripFrom ? shortDay(p.tripFrom) + (p.tripTo ? " – " + shortDay(p.tripTo) : "") : "Traveling");
    const homePlaces = state.plan.map(id => SPOTS[id]).filter(sp => sp && sp.cityId === c.id);
    const otherPlaces = state.plan.map(id => SPOTS[id]).filter(sp => sp && sp.cityId !== c.id);
    const wishes = state.wishCities.map(id => CITIES[id]).filter(Boolean);
    const placeCount = id => otherPlaces.filter(sp => sp.cityId === id).length;
    const looseCities = [...new Set(otherPlaces.map(sp => sp.cityId))].filter(id => !state.wishCities.includes(id)).map(id => CITIES[id]);
    const cityRows = [...wishes, ...looseCities];
    const empty = !homePlaces.length && !cityRows.length;

    main.innerHTML = `
      <div class="hub" style="--acc:${c.accent}">
        <header class="hub-head${c.spots[0] ? " has-photo" : ""}">
          ${c.spots[0] ? `<img class="hub-photo" src="${esc(bigPhoto(c.spots[0].image))}" alt="" aria-hidden="true"><span class="hub-shade" aria-hidden="true"></span>` : ""}
          <svg class="hub-rings" viewBox="0 0 260 260" aria-hidden="true"><circle cx="130" cy="130" r="120"/><circle cx="130" cy="130" r="92"/><circle cx="130" cy="130" r="64"/><path d="M10 130h240M130 10v240"/></svg>
          <div class="hub-top">
            <a class="hub-edit" href="#/welcome/edit">Edit setup</a>
            <span class="hub-avatar" aria-hidden="true">${esc(initials)}</span>
          </div>
          <p class="hub-hi">Hi ${esc(p.first)}</p>
          <h1>${esc(c.name)}</h1>
          <div class="hub-tags">
            <span>${esc(modeTag)}</span>
          </div>
        </header>
        <div class="hub-cards">
          <section class="hcard">
            <div class="hcard-h"><h2>Your wishlist</h2></div>
            ${empty ? `<p class="hmuted">Pick the places you want to see. They'll show up here.</p>` : ""}
            <h3 class="hsub">In ${esc(c.name)}</h3>
            <div class="hplaces">
              ${homePlaces.map(sp => `
                <button class="hplace" data-spot="${sp.id}">
                  <img src="${esc(sp.image)}" alt="" loading="lazy">
                  <span>${esc(sp.name)}</span>
                  ${state.visits[sp.id] ? `<i class="hplace-done">${ICON.check}<b class="visually-hidden">Visited</b></i>` : ""}
                </button>`).join("")}
              <a class="hplace hplace-add" href="#/city/${c.id}"><span class="hplace-plus">${ICON.plus}</span><span>Add places</span></a>
            </div>
            <h3 class="hsub">Cities to visit</h3>
            ${cityRows.map(w => { const n = placeCount(w.id); return `
              <div class="hwish">
                <a class="hwish-name" href="#/city/${w.id}"><b class="hcode" style="background:${w.accent}">${w.code}</b><span>${esc(w.name)}<small>${esc(w.country)}${n ? ` · ${n} place${n === 1 ? "" : "s"}` : ""}</small></span></a>
                <a class="hplan" href="#/travel/${w.id}" data-from="${c.id}">Plan trip</a>
              </div>`; }).join("") || `<p class="hmuted">No other cities yet.</p>`}
            <a class="hlink" href="#/explore">Explore cities</a>
          </section>
        </div>
      </div>`;

    main.querySelectorAll("[data-from]").forEach(a => a.addEventListener("click", () => { state.travelFrom = a.dataset.from; save(); }));
  }

  /* ---------------- Sheets ---------------- */
  const sheet = $("#sheet"), sheetBody = $("#sheet-body"), backdrop = $("#sheet-backdrop");
  let lastFocus = null;
  let onSheetClose = null;

  function openSheet(html, after) {
    lastFocus = document.activeElement;
    sheetBody.innerHTML = html;
    sheet.hidden = false; backdrop.hidden = false;
    requestAnimationFrame(() => { sheet.classList.add("open"); backdrop.classList.add("open"); });
    sheet.scrollTop = 0;
    if (after) after(sheetBody);
    hydratePhotos(sheetBody);
    setTimeout(() => sheet.querySelector(".sheet-close").focus({ preventScroll: true }), 60);
  }
  function closeSheet() {
    if (sheet.hidden) return;
    sheet.classList.remove("open"); backdrop.classList.remove("open");
    setTimeout(() => { sheet.hidden = true; backdrop.hidden = true; sheetBody.innerHTML = ""; }, 280);
    if (onSheetClose) { const f = onSheetClose; onSheetClose = null; f(); }
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  $(".sheet-close").onclick = closeSheet;
  backdrop.onclick = closeSheet;
  document.addEventListener("keydown", e => { if (e.key === "Escape") closeSheet(); });

  function rerender() { route(); }

  function openSpot(spotId) {
    const s = SPOTS[spotId], c = CITIES[s.cityId];
    const planned = state.plan.includes(spotId);
    const v = state.visits[spotId];
    const visitLine = v
      ? `<div class="result ${v.verified ? "ok" : "far"}"><strong>${v.verified ? "You've been here" : "Logged without location"}</strong>${fmtDate(v.ts)}${v.verified ? ` — ${v.points} points` : ""}</div>`
      : "";
    openSheet(`
      <img class="sheet-photo" src="${esc(s.image)}" alt="">
      <h2 id="sheet-title" tabindex="-1">${esc(s.name)}</h2>
      <p class="lede">${esc(s.subtitle)} — ${esc(c.name)}</p>
      <div class="facts"><span>${esc(s.category)}</span><span>${s.points} points for a verified visit</span></div>
      ${visitLine}
      <div class="stack">
        <button class="btn go block" id="checkin">${ICON.pin} ${v ? "Check in again" : "I'm here — check in"}</button>
        <div class="btn-row">
          <button class="btn line" id="toggle-plan">${planned ? "Remove from plan" : "Add to plan"}</button>
          <a class="btn line" href="https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}" target="_blank" rel="noopener">Directions</a>
        </div>
      </div>`, body => {
      $("#toggle-plan", body).onclick = () => {
        if (planned) state.plan = state.plan.filter(x => x !== spotId);
        else state.plan.push(spotId);
        save(); rerender();
        toast(planned ? "Removed from your plan" : "Added to your plan");
        openSpot(spotId);
      };
      $("#checkin", body).onclick = () => startCheckin(spotId);
    });
  }

  function startCheckin(spotId) {
    const s = SPOTS[spotId];
    sheetBody.innerHTML = `
      <h2 id="sheet-title">Checking in at ${esc(s.name)}</h2>
      <div class="locating"><div class="spinner" aria-hidden="true"></div><p>Finding your location…</p></div>`;

    if (!("geolocation" in navigator)) return checkinResult(spotId, { error: "This browser can't share your location." });
    navigator.geolocation.getCurrentPosition(
      pos => {
        const d = distanceM(pos.coords.latitude, pos.coords.longitude, s.lat, s.lng);
        const slack = Math.min(pos.coords.accuracy || 0, 100);
        checkinResult(spotId, { distance: d, verified: d - slack <= CHECKIN_RADIUS_M });
      },
      err => checkinResult(spotId, {
        error: err.code === 1
          ? "Location is turned off for this site. To verify visits, allow location in your browser settings."
          : "Couldn't find your location. Try again outside or near a window."
      }),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 }
    );
  }

  function checkinResult(spotId, r) {
    const s = SPOTS[spotId];
    let banner;
    if (r.error) banner = `<div class="result far"><strong>Location not available</strong>${esc(r.error)} You can still log this visit, but it won't earn points.</div>`;
    else if (r.verified) banner = `<div class="result ok"><strong>You're here</strong>${fmtDist(r.distance)} from ${esc(s.name)}. This visit earns ${s.points} points.</div>`;
    else banner = `<div class="result far"><strong>You're ${fmtDist(r.distance)} away</strong>Get within ${CHECKIN_RADIUS_M} m to verify your visit. You can log it anyway, without points.</div>`;

    const verified = !!r.verified;
    sheetBody.innerHTML = `
      <h2 id="sheet-title">${esc(s.name)}</h2>
      ${banner}
      ${r.error || !verified ? `<button class="btn line block" id="retry" style="margin-bottom:16px">${ICON.pin} Try location again</button>` : ""}
      ${photoFieldHTML()}
      <label class="field"><span>Note (optional)</span><textarea id="caption" placeholder="What do you want to remember?"></textarea></label>
      <button class="btn ${verified ? "go" : "primary"} block" id="save-visit">${verified ? "Save visit" : "Log visit without points"}</button>`;

    const retry = $("#retry", sheetBody);
    if (retry) retry.onclick = () => startCheckin(spotId);
    const photo = bindPhotoField(sheetBody);
    $("#save-visit", sheetBody).onclick = async e => {
      e.target.disabled = true;
      const memoryId = uid();
      let photoId = null;
      if (photo.blob) { photoId = "p_" + memoryId; try { await putPhoto(photoId, photo.blob); } catch (err) { photoId = null; toast("Couldn't save the photo on this device."); } }
      const prev = state.visits[spotId];
      const points = verified ? s.points : 0;
      const best = prev && prev.verified && !verified ? prev : null;
      state.visits[spotId] = best || { ts: Date.now(), verified, distance: r.distance != null ? Math.round(r.distance) : null, points, memoryId };
      state.memories.push({
        id: memoryId, ts: Date.now(), title: s.name, place: "", cityId: s.cityId, spotId,
        caption: $("#caption", sheetBody).value.trim(), photoId, verified
      });
      save(); rerender();
      showStampMoment(CITIES[s.cityId], s, verified, points);
    };
  }

  function showStampMoment(city, spot, verified, points) {
    sheetBody.innerHTML = `
      <div class="stamp-land">${stampSVG(city, true, { date: new Date().toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" }).toUpperCase(), rotate: -8 })}</div>
      <div class="done-text">
        <h2 id="sheet-title">${verified ? "Stamped!" : "Saved to your journal"}</h2>
        <p>${esc(spot.name)}${verified ? ` — +${points} points` : " — logged without location"}</p>
      </div>
      <div class="btn-row" style="margin-top:22px">
        <button class="btn line" id="see-journal">See passport</button>
        <button class="btn primary" id="done">Done</button>
      </div>`;
    $("#done", sheetBody).onclick = closeSheet;
    $("#see-journal", sheetBody).onclick = () => { closeSheet(); go("#/journal"); };
  }

  function photoFieldHTML(existingId) {
    return `
      <div class="field"><span>Photo (optional)</span>
        <label class="photo-pick${existingId ? " has-photo" : ""}" id="photo-pick">
          <span class="hint">${ICON.camera}<span>Take or choose a photo</span></span>
          <input type="file" accept="image/*" id="photo-input" aria-label="Take or choose a photo">
        </label>
      </div>`;
  }
  function bindPhotoField(root, existingId) {
    const holder = { blob: null };
    const pick = $("#photo-pick", root), input = $("#photo-input", root);
    if (existingId) photoURL(existingId).then(u => { if (u) pick.style.backgroundImage = `url('${u}')`; });
    input.onchange = async () => {
      const f = input.files && input.files[0];
      if (!f) return;
      try {
        holder.blob = await shrinkPhoto(f);
        const u = URL.createObjectURL(holder.blob);
        pick.style.backgroundImage = `url('${u}')`;
        pick.classList.add("has-photo");
      } catch (e) { toast("That file couldn't be opened as a photo."); }
    };
    return holder;
  }

  function openMemoryEditor(existing) {
    const m = existing || null;
    const cityOpts = `<option value="">Somewhere else</option>` + Object.values(CITIES)
      .map(c => `<option value="${c.id}" ${m && m.cityId === c.id ? "selected" : ""}>${c.flag} ${esc(c.name)}</option>`).join("");
    openSheet(`
      <h2 id="sheet-title" tabindex="-1">${m ? "Edit memory" : "Add a memory"}</h2>
      <p class="lede" style="margin-bottom:18px">A photo and a few words about a moment you want to keep.</p>
      ${photoFieldHTML(m && m.photoId)}
      <label class="field"><span>Title</span><input type="text" id="m-title" maxlength="80" placeholder="Sunset at the harbour" value="${m ? esc(m.title) : ""}"></label>
      <label class="field"><span>Place (optional)</span><input type="text" id="m-place" maxlength="80" placeholder="Lisbon, Portugal" value="${m ? esc(m.place) : ""}"></label>
      <label class="field"><span>City stamp</span><select id="m-city">${cityOpts}</select></label>
      <label class="field"><span>Note (optional)</span><textarea id="m-caption" placeholder="What do you want to remember?">${m ? esc(m.caption) : ""}</textarea></label>
      <button class="btn primary block" id="m-save">${m ? "Save changes" : "Add to journal"}</button>`, body => {
      const photo = bindPhotoField(body, m && m.photoId);
      $("#m-save", body).onclick = async e => {
        const title = $("#m-title", body).value.trim();
        if (!title) { toast("Add a title so you can find this later."); $("#m-title", body).focus(); return; }
        e.target.disabled = true;
        const id = m ? m.id : uid();
        let photoId = m ? m.photoId : null;
        if (photo.blob) {
          const newId = "p_" + id + "_" + Date.now().toString(36);
          try {
            await putPhoto(newId, photo.blob);
            if (photoId) { deletePhoto(photoId); urlCache.delete(photoId); }
            photoId = newId;
          } catch (err) { toast("Couldn't save the photo on this device."); }
        }
        const rec = {
          id, ts: m ? m.ts : Date.now(), title,
          place: $("#m-place", body).value.trim(),
          cityId: $("#m-city", body).value || null,
          spotId: m ? m.spotId : null,
          caption: $("#m-caption", body).value.trim(),
          photoId, verified: m ? m.verified : false
        };
        if (m) state.memories = state.memories.map(x => x.id === id ? rec : x);
        else state.memories.push(rec);
        save(); closeSheet(); rerender();
        toast(m ? "Changes saved" : "Added to your journal");
      };
    });
  }

  function openMemory(id) {
    const m = state.memories.find(x => x.id === id);
    if (!m) return;
    const where = [m.place, m.cityId && CITIES[m.cityId] ? `${CITIES[m.cityId].flag} ${CITIES[m.cityId].name}` : ""].filter(Boolean).join(" — ");
    openSheet(`
      ${m.photoId ? `<img class="memory-photo" data-photo="${m.photoId}" alt="">` : ""}
      <h2 id="sheet-title" tabindex="-1">${esc(m.title)}</h2>
      <p class="lede">${esc(fmtDate(m.ts))}${where ? " — " + esc(where) : ""}</p>
      ${m.spotId ? `<div class="facts"><span>${m.verified ? "Verified visit" : "Logged without location"}</span></div>` : ""}
      ${m.caption ? `<p class="memory-caption">${esc(m.caption)}</p>` : '<div style="height:16px"></div>'}
      <div class="btn-row">
        <button class="btn line" id="m-edit">Edit</button>
        ${m.photoId ? `<button class="btn line" id="m-share">Share photo</button>` : ""}
      </div>
      <div style="text-align:center;margin-top:14px"><button class="btn danger" id="m-delete">Delete memory</button></div>`, body => {
      $("#m-edit", body).onclick = () => openMemoryEditor(m);
      const share = $("#m-share", body);
      if (share) share.onclick = () => sharePhoto(m);
      $("#m-delete", body).onclick = async () => {
        if (!confirm(`Delete “${m.title}”? This can't be undone.`)) return;
        state.memories = state.memories.filter(x => x.id !== m.id);
        if (m.spotId && state.visits[m.spotId] && state.visits[m.spotId].memoryId === m.id) {
          const other = state.memories.filter(x => x.spotId === m.spotId).sort((a, b) => b.ts - a.ts)[0];
          if (other) state.visits[m.spotId].memoryId = other.id;
          else delete state.visits[m.spotId];
        }
        if (m.photoId) { await deletePhoto(m.photoId); urlCache.delete(m.photoId); }
        save(); closeSheet(); rerender();
        toast("Memory deleted");
      };
    });
  }

  async function sharePhoto(m) {
    try {
      const blob = await getPhoto(m.photoId);
      const file = new File([blob], (m.title || "memory").replace(/[^\w\- ]+/g, "") + ".jpg", { type: "image/jpeg" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: m.title, text: m.caption || m.title });
      } else {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(file); a.download = file.name; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      }
    } catch (e) { if (e && e.name !== "AbortError") toast("Couldn't share this photo."); }
  }

  /* ---------------- Backup ---------------- */
  const blobToDataURL = b => new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(b); });
  async function exportBackup() {
    toast("Preparing backup…");
    const photos = {};
    for (const m of state.memories) {
      if (m.photoId) { const b = await getPhoto(m.photoId).catch(() => null); if (b) photos[m.photoId] = await blobToDataURL(b); }
    }
    const data = JSON.stringify({ app: "wanderquest", version: 3, savedAt: new Date().toISOString(), state, photos });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([data], { type: "application/json" }));
    a.download = `wanderquest-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast("Backup saved");
  }
  async function importBackup(file) {
    try {
      const data = JSON.parse(await file.text());
      if (data.app !== "wanderquest" || !data.state) throw new Error("not a backup");
      if (!confirm("Replace what's on this device with the backup?")) return;
      for (const [id, url] of Object.entries(data.photos || {})) {
        const blob = await (await fetch(url)).blob();
        await putPhoto(id, blob);
      }
      state = normalize(data.state);
      urlCache.clear();
      save(); rerender();
      uploadPendingPhotos();
      toast("Backup restored");
    } catch (e) { toast("That file isn't a WanderQuest backup."); }
  }

  /* ---------------- Toast ---------------- */
  let toastTimer;
  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg; t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
  }

  /* ---------------- Routing ---------------- */
  function go(hash) { if (location.hash !== hash) location.hash = hash; else route(); }
  let lastRoute = "";
  function route() {
    const h = location.hash || (state.profile ? "#/home" : "#/welcome");
    const [, page, arg] = h.split("/");
    const changed = h !== lastRoute;
    lastRoute = h;
    stopSlides();
    document.body.classList.remove("on-photo");
    if (page !== "welcome") { document.body.classList.remove("onboarding"); draft = null; }
    if (page === "login") return state.profile && user ? go("#/home") : viewLogin();
    if (!state.profile && page !== "welcome") return go("#/welcome");
    if (page === "welcome") {
      if (!draft || (arg === "edit" && !draft.editing)) startOnboarding(arg === "edit" && !!state.profile);
      viewOnboarding();
    }
    else if (page === "home") viewHome();
    else if (page === "explore") viewExplore();
    else if (page === "city") viewCity(arg);
    else if (page === "plan") viewPlan();
    else if (page === "travel") viewTravel(arg);
    else if (page === "journal") viewJournal();
    else viewHome();
    if (changed) { window.scrollTo(0, 0); }
  }
  window.addEventListener("hashchange", () => { if (!sheet.hidden) closeSheet(); route(); main.focus({ preventScroll: true }); });

  main.addEventListener("click", e => {
    const spot = e.target.closest("[data-spot]");
    if (spot) { e.preventDefault(); openSpot(spot.dataset.spot); return; }
    const mem = e.target.closest("[data-memory]");
    if (mem) { e.preventDefault(); openMemory(mem.dataset.memory); }
  });

  // Hide images that fail to load (for example when offline) instead of showing a broken icon.
  document.addEventListener("error", e => {
    if (e.target && e.target.tagName === "IMG") e.target.style.visibility = "hidden";
  }, true);

  load();
  route();
  startCloud().then(() => {
    // Logged in but setup not finished: fill in the name from the account.
    if (user && !state.profile && /^#\/welcome/.test(location.hash) && onbStep === 0) { draft = null; rerender(); }
  });

  if ("serviceWorker" in navigator && window.isSecureContext) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
})();
