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
  let state = { plan: [], visits: {}, memories: [], travelFrom: "" };

  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const s = JSON.parse(raw);
        state = { plan: s.plan || [], visits: s.visits || {}, memories: s.memories || [], travelFrom: s.travelFrom || "" };
      }
    } catch (e) { /* storage unavailable: start empty */ }
  }
  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
    catch (e) { toast("Couldn't save on this device. Storage may be full."); }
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
  async function putPhoto(id, blob) {
    const d = await db();
    return new Promise((res, rej) => {
      const tx = d.transaction("photos", "readwrite");
      tx.objectStore("photos").put(blob, id);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
  }
  async function getPhoto(id) {
    const d = await db();
    return new Promise((res, rej) => {
      const r = d.transaction("photos").objectStore("photos").get(id);
      r.onsuccess = () => res(r.result || null); r.onerror = () => rej(r.error);
    });
  }
  async function deletePhoto(id) {
    const d = await db();
    return new Promise(res => {
      const tx = d.transaction("photos", "readwrite");
      tx.objectStore("photos").delete(id);
      tx.oncomplete = res; tx.onerror = res;
    });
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
    setTab("explore");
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
    setTab("explore");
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
    const byCity = {};
    state.plan.forEach(id => { const s = SPOTS[id]; if (s) (byCity[s.cityId] = byCity[s.cityId] || []).push(s); });
    const cityIds = Object.keys(byCity);

    if (!cityIds.length) {
      main.innerHTML = `
        <header class="page-head"><h1>Your plan</h1></header>
        <div class="empty">
          <strong>Nothing planned yet</strong>
          Open a city, tap a landmark, and choose “Add to plan”. Everything you add shows up here, grouped by city.
          <a class="btn primary block" href="#/explore">Browse cities</a>
        </div>`;
      return;
    }

    const groups = cityIds.map(cid => {
      const c = CITIES[cid];
      const list = byCity[cid];
      const done = list.filter(s => state.visits[s.id]).length;
      return `
        <section class="plan-city">
          <h2><a href="#/city/${c.id}">${c.flag} ${esc(c.name)}</a><small>${done} of ${list.length} done</small></h2>
          <ul class="spots">${list.map(s => `
            <li class="spot">
              <a class="spot-link" href="#/plan" data-spot="${s.id}">
                <img src="${esc(s.image)}" alt="" loading="lazy">
                <div><h3>${esc(s.name)}</h3><div class="sub">${esc(s.subtitle)}</div></div>
                ${visitStatus(s.id)}
              </a>
            </li>`).join("")}
          </ul>
        </section>`;
    }).join("");

    main.innerHTML = `
      <header class="page-head">
        <h1>Your plan</h1>
        <p>${state.plan.length} ${state.plan.length === 1 ? "landmark" : "landmarks"} in ${cityIds.length} ${cityIds.length === 1 ? "city" : "cities"}. Tap one to check in when you get there.</p>
      </header>
      ${groups}`;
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
      <h2 class="section-title">Your data</h2>
      <p class="fineprint">Everything is saved on this device only. Save a backup file now and then so you don't lose your photos if you change phones.</p>
      <div class="data-tools">
        <button class="btn line" id="export">Save backup</button>
        <label class="btn line" style="position:relative">Restore backup<input type="file" accept="application/json,.json" id="import" class="visually-hidden"></label>
      </div>`;

    hydratePhotos(main);
    $("#add-memory").onclick = () => openMemoryEditor();
    $("#export").onclick = exportBackup;
    $("#import").onchange = e => e.target.files[0] && importBackup(e.target.files[0]);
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
      state = { plan: data.state.plan || [], visits: data.state.visits || {}, memories: data.state.memories || [], travelFrom: data.state.travelFrom || "" };
      urlCache.clear();
      save(); rerender();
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
    const h = location.hash || "#/explore";
    const [, page, arg] = h.split("/");
    const changed = h !== lastRoute;
    lastRoute = h;
    stopSlides();
    document.body.classList.remove("on-photo");
    if (page === "city") viewCity(arg);
    else if (page === "plan") viewPlan();
    else if (page === "travel") viewTravel(arg);
    else if (page === "journal") viewJournal();
    else viewExplore();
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

  if ("serviceWorker" in navigator && window.isSecureContext) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
})();
