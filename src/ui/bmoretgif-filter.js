/**
 * Plans ef71ef8 and e057b71: bmoreTGIF's reader's filter, one module for its three pages (plan 5c7455f): the daemon's,
 * the hosted copy and the public issue page. It builds the filter row inside the page's empty
 * `<details class="filter" id="filter">`: "Showing N of M · filter ▾", opening to the sources, Fri/Sat/Sun, a
 * start-time window and a distance ("[X] miles from [near me | an address]"), with Clear. The filter is kept in the
 * address (?src=a,b&days=fri,sat&from=18:00&to=23:59&near=39.286,-76.613&miles=2, beside the page's own words and its
 * #hash) and in this browser, the address winning. A point is found in the reader's browser (its geolocation on the
 * press, or one OpenStreetMap search for a typed address) and rounded to 3 decimals; nothing of it goes to the page's
 * server.
 *
 * A plain script, as the pages' own are: it defines globalThis.bmoretgifFilter and nothing else.
 *   const filter = bmoretgifFilter.create({ root, onChange });
 *   filter.cardPasses(card, weekend), filter.standingPasses(row, weekend), filter.coordsOf(item), filter.active(),
 *   filter.row(sources, shown, total, unplaced): the row's line and checks as the filter is.
 */
"use strict";

(() => {
  const FILTER_KEY = "bmoretgif.filter";
  const FILTER_DAYS = ["fri", "sat", "sun"];
  const FILTER_PARAMS = ["src", "days", "from", "to", "near", "miles"];
  const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
  /** OpenStreetMap's search (plan e057b71): one request on submit, the first match, the Baltimore area preferred. */
  const NOMINATIM = "https://nominatim.openstreetmap.org/search";
  const BALTIMORE_VIEWBOX = "-76.85,39.45,-76.45,39.15";

  /** The row's own markup: static words, no reader's text. */
  const ROW = `
<summary id="filter-summary">Showing 0 of 0 · filter ▾</summary>
<fieldset>
  <legend>sources</legend>
  <div class="checks" id="filter-sources"></div>
</fieldset>
<fieldset id="filter-days">
  <legend>days</legend>
  <div class="checks">
    <label><input type="checkbox" value="fri" /> Fri</label>
    <label><input type="checkbox" value="sat" /> Sat</label>
    <label><input type="checkbox" value="sun" /> Sun</label>
  </div>
</fieldset>
<fieldset id="filter-distance">
  <legend>distance</legend>
  <div class="checks">
    <label><input type="number" id="filter-miles" min="0.1" max="500" step="0.5" inputmode="decimal" aria-label="Miles" /> miles from</label>
    <button type="button" id="filter-near-me">near me</button>
  </div>
  <form class="checks" id="filter-address-form">
    <input type="text" id="filter-address" placeholder="or an address" aria-label="An address" autocomplete="off" />
    <button type="submit">Use it</button>
  </form>
  <p class="quiet" id="filter-near" aria-live="polite"></p>
  <p class="quiet">A typed address goes to OpenStreetMap's search to be found; where you are never goes to this page's server.</p>
</fieldset>
<fieldset>
  <legend>starting</legend>
  <div class="checks">
    <label>from <input type="time" id="filter-from" /></label>
    <label>to <input type="time" id="filter-to" /></label>
  </div>
</fieldset>
<p class="control"><button type="button" id="filter-clear">Clear</button></p>
`;

  function stored(key) {
    try {
      return localStorage.getItem(key) || "";
    } catch {
      return "";
    }
  }

  function store(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* private browsing: not remembered */
    }
  }

  /**
   * A filter from what was kept, every field checked: a list of ids or days, or null; a "HH:MM", or null. All three days
   * is no day filter, and so is a list of days none of which is one (an empty list is every day unchecked).
   */
  function filterFrom(raw) {
    const list = (value, keep) => (Array.isArray(value) ? [...new Set(value.filter((v) => typeof v === "string" && keep(v)))] : null);
    const clock = (value) => (typeof value === "string" && CLOCK.test(value) ? value : null);
    const asked = list(raw && raw.days, () => true);
    const days = asked && asked.length && !asked.some((v) => FILTER_DAYS.includes(v)) ? null : list(raw && raw.days, (v) => FILTER_DAYS.includes(v));
    return {
      sources: list(raw && raw.sources, (v) => v.trim() !== ""),
      days: days && days.length === FILTER_DAYS.length ? null : days && FILTER_DAYS.filter((d) => days.includes(d)),
      from: clock(raw && raw.from),
      to: clock(raw && raw.to),
      near: pointFrom(raw && raw.near),
      miles: typeof (raw && raw.miles) === "number" && raw.miles > 0 && raw.miles <= 500 ? Math.round(raw.miles * 10) / 10 : null,
    };
  }

  /** A point on the earth, rounded to 3 decimals (about 100 m, plan e057b71): a shared link never carries an exact home. */
  function pointFrom(value) {
    const lat = value && Number(value.lat);
    const lng = value && Number(value.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    const round = (n) => Math.round(n * 1000) / 1000;
    return { lat: round(lat), lng: round(lng) };
  }

  /** The filter as kept: from the address when it names any of it, else this browser's; each field null when it filters nothing. */
  function startingFilter() {
    const params = new URLSearchParams(location.search);
    const list = (key) => (params.has(key) ? params.get(key).split(",").map((v) => v.trim()).filter(Boolean) : null);
    if (FILTER_PARAMS.some((key) => params.has(key))) {
      const [lat, lng] = (params.get("near") || "").split(",");
      const miles = params.has("miles") ? Number(params.get("miles")) : null;
      return filterFrom({ sources: list("src"), days: list("days"), from: params.get("from"), to: params.get("to"), near: lat && lng ? { lat, lng } : null, miles });
    }
    try {
      return filterFrom(JSON.parse(stored(FILTER_KEY) || "null"));
    } catch {
      return filterFrom(null);
    }
  }

  /** The start's day of the weekend ("fri", "sat", "sun"), or null for a day outside it. */
  const dayOfWeekend = (date, weekend) => FILTER_DAYS.find((d) => weekend && weekend[d] === date) || null;

  /** A card's or row's place as a point (plan e057b71: `coords`, filled from the place lookup), or null when it has none. */
  const coordsOf = (item) => (item && item.coords ? pointFrom(item.coords) : null);

  /** Straight-line miles between two points (haversine). */
  function milesBetween(a, b) {
    const rad = (d) => (d * Math.PI) / 180;
    const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
    return 2 * 3958.8 * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /** The filter row in `root` (the page's empty <details>), and the rules; `onChange` once the filter has changed and been kept. */
  function create({ root = null, onChange = () => {} } = {}) {
    let filter = startingFilter();
    if (root) root.innerHTML = ROW;
    const ui = {
      summary: root && root.querySelector("#filter-summary"),
      sources: root && root.querySelector("#filter-sources"),
      days: root ? root.querySelectorAll("#filter-days input[type=checkbox]") : [],
      from: root && root.querySelector("#filter-from"),
      to: root && root.querySelector("#filter-to"),
      clear: root && root.querySelector("#filter-clear"),
      miles: root && root.querySelector("#filter-miles"),
      nearMe: root && root.querySelector("#filter-near-me"),
      addressForm: root && root.querySelector("#filter-address-form"),
      address: root && root.querySelector("#filter-address"),
      near: root && root.querySelector("#filter-near"),
    };
    /** A distance filters only with both its point and its miles. */
    const distanceOn = () => filter.near !== null && filter.miles !== null;
    const filterActive = () => filter.sources !== null || filter.days !== null || filter.from !== null || filter.to !== null || distanceOn();

    /** The filter into the address (`?src=a,b&days=fri,sat&from=18:00&to=23:59`, the page's other words and its #hash kept) and this browser. */
    function keepFilter() {
      const params = new URLSearchParams(location.search);
      for (const key of FILTER_PARAMS) params.delete(key);
      const ours = [
        ["src", filter.sources && filter.sources.map(encodeURIComponent).join(",")],
        ["days", filter.days && filter.days.join(",")],
        ["from", filter.from],
        ["to", filter.to],
        ["near", filter.near && `${filter.near.lat.toFixed(3)},${filter.near.lng.toFixed(3)}`],
        ["miles", filter.miles === null ? null : String(filter.miles)],
      ].filter(([, value]) => value !== null).map(([key, value]) => `${key}=${value}`);
      const search = [params.toString(), ...ours].filter(Boolean).join("&");
      try {
        history.replaceState(history.state, "", `${location.pathname}${search ? `?${search}` : ""}${location.hash}`);
      } catch {
        /* an address that cannot be rewritten: the filter still holds here */
      }
      store(FILTER_KEY, JSON.stringify(filter));
    }

    /** A start's time in the window [from, to], a window past midnight when from is later than to; a day alone has no time to judge. */
    function inWindow(clock) {
      if (!CLOCK.test(clock)) return true;
      const from = filter.from || "00:00";
      const to = filter.to || "23:59";
      return from <= to ? clock >= from && clock <= to : clock >= from || clock <= to;
    }

    /** Rule 3 (b, c): any start on a checked day of the weekend, its time in the window when `timed`; no starts passes. */
    function startsPass(starts, weekend, timed = true) {
      if (!Array.isArray(starts) || starts.length === 0) return true;
      if (filter.days === null && !(timed && (filter.from !== null || filter.to !== null))) return true;
      return starts.some((start) => {
        if (typeof start !== "string") return false;
        const day = dayOfWeekend(start.slice(0, 10), weekend);
        if (!day || (filter.days !== null && !filter.days.includes(day))) return false;
        return !timed || inWindow(start.slice(11, 16));
      });
    }

    /** Rule 3 (a): any of its sources checked; one that names none is shown. */
    function sourcesPass(ids) {
      if (filter.sources === null) return true;
      const named = Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
      return named.length === 0 || named.some((id) => filter.sources.includes(id));
    }

    /** The distance: within the miles of the point; one without a place passes (the row counts them). */
    function nearPasses(item) {
      if (!distanceOn()) return true;
      const at = coordsOf(item);
      return !at || milesBetween(filter.near, at) <= filter.miles;
    }

    const cardPasses = (happening, weekend) => sourcesPass(happening.sources) && startsPass(happening.starts, weekend) && nearPasses(happening);
    const standingPasses = (row, weekend) => sourcesPass(row.sources) && startsPass(row.starts, weekend, false) && nearPasses(row);

    /** A source's check: its label as text. */
    const label = (s) => {
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = s.id;
      const words = document.createElement("label");
      words.append(box, ` ${s.label || s.id}`);
      return words;
    };

    /** The row's line and checks as the filter is: the sources by their labels, the days, the window, the distance. */
    function row(sourcesOfIssue, shown, total, unplaced = 0) {
      if (!root) return;
      const placeless = distanceOn() && unplaced > 0 ? ` · ${unplaced} with no location` : "";
      ui.summary.textContent = `Showing ${shown} of ${total}${placeless} · filter ▾`;
      const sources = (Array.isArray(sourcesOfIssue) ? sourcesOfIssue : []).filter((s) => s && typeof s.id === "string");
      const key = sources.map((s) => s.id).join(" ");
      if (ui.sources.dataset.key !== key) {
        ui.sources.dataset.key = key;
        ui.sources.replaceChildren(...sources.map((s) => label(s)));
      }
      for (const box of ui.sources.querySelectorAll("input")) box.checked = filter.sources === null || filter.sources.includes(box.value);
      for (const box of ui.days) box.checked = filter.days === null || filter.days.includes(box.value);
      ui.from.value = filter.from || "";
      ui.to.value = filter.to || "";
      if (ui.miles) ui.miles.value = filter.miles === null ? "" : String(filter.miles);
      if (ui.near && !ui.near.dataset.said) ui.near.textContent = filter.near ? `From ${filter.near.lat.toFixed(3)}, ${filter.near.lng.toFixed(3)}.` : "";
    }

    /** A point for the distance, and the line said of it (cleared at the next render's own line when `said` is empty). */
    function nearFound(point, said) {
      if (ui.near) {
        ui.near.dataset.said = said ? "1" : "";
        ui.near.textContent = said;
      }
      filterChanged({ near: point, miles: filter.miles === null ? 2 : filter.miles });
    }

    async function findAddress(words) {
      const url = `${NOMINATIM}?${new URLSearchParams({ q: words, format: "jsonv2", limit: "1", countrycodes: "us", viewbox: BALTIMORE_VIEWBOX })}`;
      ui.near.dataset.said = "1";
      ui.near.textContent = "Finding it on OpenStreetMap…";
      try {
        // Straight from this browser to OpenStreetMap, with this page's origin as its Referer (its usage policy asks one), never the daemon.
        const answer = await fetch(url, { credentials: "omit", referrerPolicy: "strict-origin", headers: { accept: "application/json" } });
        if (!answer.ok) {
          ui.near.textContent = "OpenStreetMap could not be asked just now.";
          return;
        }
        const found = await answer.json();
        const point = Array.isArray(found) && found[0] ? pointFrom({ lat: found[0].lat, lng: found[0].lon }) : null;
        if (!point) {
          ui.near.textContent = "OpenStreetMap found no such place; try it with its street and city.";
          return;
        }
        nearFound(point, `From ${typeof found[0].display_name === "string" ? found[0].display_name : "the address"}. © OpenStreetMap contributors`);
      } catch {
        ui.near.textContent = "OpenStreetMap could not be asked just now.";
      }
    }

    /** A change to the checks: all of a kind checked is no filter of it. */
    function filterChanged(next) {
      filter = filterFrom({ ...filter, ...next });
      keepFilter();
      onChange();
    }

    if (root) {
      const checked = (boxes) => {
        const all = [...boxes];
        return all.every((box) => box.checked) ? null : all.filter((box) => box.checked).map((box) => box.value);
      };
      ui.sources.addEventListener("change", () => filterChanged({ sources: checked(ui.sources.querySelectorAll("input")) }));
      for (const box of ui.days) box.addEventListener("change", () => filterChanged({ days: checked(ui.days) }));
      ui.from.addEventListener("change", () => filterChanged({ from: ui.from.value || null }));
      ui.to.addEventListener("change", () => filterChanged({ to: ui.to.value || null }));
      ui.clear.addEventListener("click", () => {
        if (ui.near) {
          ui.near.dataset.said = "";
          ui.near.textContent = "";
        }
        if (ui.address) ui.address.value = "";
        filterChanged({ sources: null, days: null, from: null, to: null, near: null, miles: null });
      });
      if (ui.miles) {
        ui.miles.addEventListener("change", () => {
          const miles = Number(ui.miles.value);
          filterChanged({ miles: ui.miles.value.trim() && miles > 0 ? miles : null });
        });
        // Near me: the browser's own place, asked on the press only, never kept beyond the rounded point.
        ui.nearMe.addEventListener("click", () => {
          if (!navigator.geolocation) {
            ui.near.textContent = "This browser cannot say where you are.";
            return;
          }
          ui.near.dataset.said = "1";
          ui.near.textContent = "Asking this browser where you are…";
          navigator.geolocation.getCurrentPosition(
            (where) => nearFound(pointFrom({ lat: where.coords.latitude, lng: where.coords.longitude }), "From where you are."),
            () => {
              ui.near.textContent = "Where you are was not given; an address will do.";
            },
            { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 },
          );
        });
        ui.addressForm.addEventListener("submit", (event) => {
          event.preventDefault();
          const words = ui.address.value.trim();
          if (words) void findAddress(words);
        });
      }
      if (filterActive()) keepFilter();
    }

    return {
      active: () => filterActive(),
      distanceOn: () => distanceOn(),
      cardPasses: (card, weekend) => cardPasses(card, weekend),
      standingPasses: (standingRow, weekend) => standingPasses(standingRow, weekend),
      coordsOf,
      row,
      get state() {
        return filter;
      },
    };
  }

  globalThis.bmoretgifFilter = { create, filterFrom, pointFrom, coordsOf, milesBetween };
})();
