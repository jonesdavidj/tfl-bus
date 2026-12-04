const byId = (id) => document.getElementById(id);
const ui = {
  tabs: byId("tabs"), title: byId("title"), source: byId("source"),
  locate: byId("locate"), useHome: byId("use-home"), choices: byId("choices"),
  choice: byId("choice"), choiceLabel: byId("choice-label"), stop: byId("stop"),
  name: byId("stop-name"), distance: byId("stop-distance"), refresh: byId("refresh"),
  status: byId("status"), departures: byId("departures"), rows: byId("rows"),
  dialog: byId("home-dialog"), form: byId("home-form"), latitude: byId("latitude"),
  longitude: byId("longitude"), homeStatus: byId("home-status"), clearHome: byId("clear-home"),
};

const HOME_KEY = "bus.home";
const ROUTES_KEY = "bus.routes";
const DEFAULT_ROUTES = ["K3", "281", "71"];
const ROUTE_NUMBER = /^[A-Z0-9]{1,12}$/;
const DIRECTION_COOKIE_AGE = 365 * 24 * 60 * 60;
let home = readHome();
let {routes, startup} = readRouteSettings();
let position = home;
let locationSource = "Home";
let mode = startup || (routes[0] ?? "nearby");
let selection = [];
let request;
let renderedBoard;
let settingsRequest;
let routeResults = [];
const preferences = new Map();
const londonClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function readHome() {
  try {
    const saved = JSON.parse(localStorage.getItem(HOME_KEY));
    if (Number.isFinite(saved?.lat) && Number.isFinite(saved?.lon)
        && Math.abs(saved.lat) <= 90 && Math.abs(saved.lon) <= 180) return saved;
  } catch {
    // Browsers can block storage. Device location remains available.
  }
  return null;
}

function readRouteSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(ROUTES_KEY));
    const lines = Array.isArray(saved) ? saved : saved?.routes;
    if (Array.isArray(lines) && lines.every((line) =>
      typeof line === "string" && ROUTE_NUMBER.test(line))) {
      const selected = saved.startup;
      return {
        routes: [...new Set(lines)],
        startup: selected === "nearby" || lines.includes(selected) ? selected : "",
      };
    }
  } catch {
    // Use the default routes if storage is blocked or invalid.
  }
  return {routes: DEFAULT_ROUTES, startup: ""};
}

function renderTabs() {
  ui.tabs.replaceChildren(...[...routes, "nearby"].map((line) => {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.dataset.mode = line;
    tab.textContent = line === "nearby" ? "Nearby stops" : line;
    tab.setAttribute("aria-pressed", String(line === mode));
    return tab;
  }));
}

function directionCookieName(line) {
  return `bus.direction.${line}`;
}

function readDirection(line) {
  const prefix = `${directionCookieName(line)}=`;
  try {
    const cookie = document.cookie.split(";").map((part) => part.trim())
      .find((part) => part.startsWith(prefix));
    return cookie?.slice(prefix.length);
  } catch {
    return undefined;
  }
}

function saveDirection(line, direction) {
  try {
    const secure = location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${directionCookieName(line)}=${direction}; Max-Age=${DIRECTION_COOKIE_AGE}; Path=/; SameSite=Lax${secure}`;
  } catch {
    // The in-memory preference still works when cookies are unavailable.
  }
}

function locate() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Device location requires HTTPS or localhost."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({coords}) => resolve({lat: coords.latitude, lon: coords.longitude}),
      () => reject(new Error("Could not get your location. Check browser permissions.")),
      {enableHighAccuracy: true, timeout: 10000, maximumAge: 30000},
    );
  });
}

async function getJSON(path, signal) {
  const response = await fetch(path, {
    signal, redirect: "manual", headers: {Accept: "application/json"},
  });
  if (response.type === "opaqueredirect" || [401, 403].includes(response.status)) {
    throw new Error("The API request was redirected or denied. Reload the page to check your Cloudflare Access session.");
  }
  const contentType = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    const ray = response.headers.get("CF-Ray");
    const reference = ray ? ` · Cloudflare Ray ${ray}` : "";
    throw new Error(`Bus API returned an unexpected response (HTTP ${response.status}${reference}).`);
  }
  let data;
  try {
    data = await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`Bus API returned invalid JSON (HTTP ${response.status}).`);
    }
    throw error;
  }
  if (!response.ok) throw new Error(data?.error || `Bus API failed (HTTP ${response.status}).`);
  return data;
}

function beginRequest() {
  request?.abort();
  request = new AbortController();
  return request.signal;
}

function status(message) {
  ui.status.textContent = message;
  ui.status.hidden = !message;
}

function clearDepartures() {
  renderedBoard = null;
  ui.departures.hidden = true;
  ui.rows.replaceChildren();
}

async function loadBoard() {
  const signal = beginRequest();
  selection = [];
  ui.choices.hidden = true;
  ui.stop.hidden = true;
  clearDepartures();

  const nearby = mode === "nearby";
  ui.title.textContent = nearby ? "Nearby bus stops" : `Route ${mode}`;
  ui.source.textContent = position ? `Location · ${locationSource}` : "Choose a location to find your stop.";
  ui.useHome.hidden = !home || locationSource === "Home";
  if (!position) {
    status("Use your location or save home in settings.");
    return;
  }

  status("Finding bus stops…");
  try {
    const params = new URLSearchParams({lat: position.lat, lon: position.lon});
    if (!nearby) params.set("line", mode);
    const data = await getJSON(`/api/${nearby ? "nearby" : "route"}?${params}`, signal);
    if (signal.aborted) return;
    selection = nearby ? data.stops.map((stop) => ({id: stop.id, stop})) : data.directions;
    if (!selection.length) {
      status("No TfL bus stops found within 1 km.");
      return;
    }
    ui.choiceLabel.textContent = nearby ? "Bus stop" : "Direction";
    ui.choice.replaceChildren(...selection.map((item) => {
      if (!nearby) {
        const label = item.centre_label ? `${item.centre_label} · ${item.destination}` : `Towards ${item.destination}`;
        return new Option(label, item.id);
      }
      return new Option(`${stopName(item.stop)} · ${formatDistance(item.stop.distance)}`, item.id);
    }));
    const preferred = preferences.get(mode) ?? (nearby ? undefined : readDirection(mode));
    const saved = selection.find((item) => item.id === preferred);
    const towardsCentre = nearby ? undefined
      : selection.find((item) => item.centre_direction === "towards");
    const closest = () => [...selection].sort((a, b) => a.stop.distance - b.stop.distance)[0];
    ui.choice.value = (saved ?? towardsCentre ?? closest()).id;
    ui.choices.hidden = false;
    await loadArrivals();
  } catch (error) {
    if (!signal.aborted) status(`${error.message} Select the route or stop view to retry.`);
  }
}

function stopName(stop) {
  return stop.letter ? `${stop.name} · ${stop.letter}` : stop.name;
}

function formatDistance(metres) {
  return metres < 1000 ? `${metres} m` : `${(metres / 1000).toFixed(1)} km`;
}

async function loadArrivals() {
  const item = selection.find((candidate) => candidate.id === ui.choice.value);
  if (!item) return;
  const signal = beginRequest();
  const line = mode;
  ui.stop.hidden = false;
  ui.name.textContent = stopName(item.stop);
  ui.distance.textContent = `${formatDistance(item.stop.distance)} away · straight-line distance`;
  const board = `${line}/${item.id}/${item.stop.id}`;
  if (renderedBoard !== board) {
    clearDepartures();
    status("Loading live arrivals…");
  }
  ui.refresh.disabled = true;
  try {
    const {arrivals} = await getJSON(`/api/stop/${item.stop.id}/arrivals`, signal);
    if (signal.aborted) return;
    const filtered = line === "nearby" ? arrivals : arrivals.filter((row) =>
      row.line === line && row.destinationId !== item.stop.id
      && (!item.shared || row.direction === item.id));
    showArrivals(filtered, item.stop.id, signal);
    renderedBoard = board;
    if (!filtered.length && line !== "nearby") checkTimetable(line, item, signal);
  } catch (error) {
    if (!signal.aborted) {
      clearDepartures();
      status(error.message);
    }
  } finally {
    if (!signal.aborted) ui.refresh.disabled = false;
  }
}

async function checkTimetable(line, item, signal) {
  const query = new URLSearchParams({line, direction: item.id});
  try {
    const {outsideServiceHours} = await getJSON(`/api/stop/${item.stop.id}/timetable?${query}`, signal);
    if (!signal.aborted && outsideServiceHours) {
      status("Outside normal service hours at this stop, according to the TfL timetable.");
    }
  } catch {
    // An unavailable timetable leaves the live-arrivals status in place.
  }
}

function dueTime(expected, now) {
  const due = document.createElement("time");
  const time = new Date(expected);
  const minutes = Math.ceil((time.getTime() - now) / 60000);
  due.className = "due";
  due.dateTime = expected;
  due.title = `${londonClock.format(time)} London time`;
  due.textContent = minutes <= 0 ? "Due" : `${minutes} min`;
  return due;
}

async function showApproach(container, arrival, stopId, signal) {
  container.textContent = "Loading stop predictions…";
  const query = new URLSearchParams({line: arrival.line});
  try {
    const {stops} = await getJSON(`/api/stop/${stopId}/vehicle/${arrival.vehicle}/stops?${query}`, signal);
    if (signal.aborted) return;
    if (!stops.length) {
      container.textContent = "TfL hasn’t published stop-by-stop predictions for this bus to your stop.";
      return;
    }
    const list = document.createElement("ol");
    const now = Date.now();
    list.className = "approach-stops";
    stops.forEach((stop, index) => {
      const row = document.createElement("li");
      const name = document.createElement("span");
      const label = stop.boarding ? "Your stop" : index === 0 ? "Next predicted stop" : "";
      name.textContent = label ? `${label} · ${stop.name}` : stop.name;
      row.append(name, dueTime(stop.expected, now));
      list.append(row);
    });
    container.replaceChildren(list);
  } catch (error) {
    if (!signal.aborted) container.textContent = error.message;
  }
}

function showArrivals(arrivals, stopId, signal) {
  status(arrivals.length ? "" : "No live arrivals predicted for this selection.");
  const expanded = ui.rows.querySelector("details[open]")?.dataset.bus;
  const focused = document.activeElement?.closest("#rows details")?.dataset.bus;
  let restoreFocus;
  const now = Date.now();
  ui.rows.replaceChildren(...arrivals.map((arrival) => {
    const row = document.createElement("li");
    const headline = document.createElement(arrival.vehicle ? "summary" : "div");
    headline.className = "arrival";
    const line = document.createElement("span");
    const destination = document.createElement("span");
    line.className = "line";
    destination.className = "destination";
    line.textContent = arrival.line;
    destination.textContent = arrival.destination;
    headline.append(line, destination, dueTime(arrival.expected, now));

    if (!arrival.vehicle) {
      row.append(headline);
      return row;
    }

    const details = document.createElement("details");
    const approach = document.createElement("div");
    approach.className = "approach";
    approach.setAttribute("aria-live", "polite");
    details.name = "arrival-approach";
    details.dataset.bus = `${arrival.line}/${arrival.vehicle}`;
    details.open = details.dataset.bus === expanded;
    details.addEventListener("toggle", () => {
      if (details.open && !signal.aborted) showApproach(approach, arrival, stopId, signal);
    });
    details.append(headline, approach);
    row.append(details);
    if (details.dataset.bus === focused) restoreFocus = headline;
    return row;
  }));
  ui.departures.hidden = !arrivals.length;
  restoreFocus?.focus({preventScroll: true});
}

ui.tabs.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-mode]");
  if (!button) return;
  mode = button.dataset.mode;
  for (const tab of ui.tabs.querySelectorAll("button")) {
    tab.setAttribute("aria-pressed", String(tab === button));
  }
  loadBoard();
});

ui.choice.addEventListener("change", () => {
  const chosen = selection.find((item) => item.id === ui.choice.value);
  if (!chosen) return;
  preferences.set(mode, chosen.id);
  if (mode !== "nearby") saveDirection(mode, chosen.id);
  loadArrivals();
});
ui.refresh.addEventListener("click", loadArrivals);
ui.locate.addEventListener("click", async () => {
  ui.locate.disabled = true;
  try {
    position = await locate();
    preferences.delete("nearby");
    locationSource = "Current location";
    await loadBoard();
  } catch (error) {
    if (!position && home) {
      position = home;
      locationSource = "Home";
      await loadBoard();
    }
    ui.source.textContent = position ? `${error.message} Using ${locationSource.toLowerCase()}.` : error.message;
  } finally {
    ui.locate.disabled = false;
  }
});
ui.useHome.addEventListener("click", () => {
  position = home;
  preferences.delete("nearby");
  locationSource = "Home";
  loadBoard();
});

function homeMessage(message) {
  ui.homeStatus.hidden = !message;
  ui.homeStatus.textContent = message;
}

function routeMessage(message) {
  const status = byId("route-status");
  status.hidden = !message;
  status.textContent = message;
}

function moveRoute(line, offset) {
  const index = routes.indexOf(line);
  const destination = index + offset;
  if (destination < 0 || destination >= routes.length) return;
  const updated = [...routes];
  updated.splice(index, 1);
  updated.splice(destination, 0, line);
  if (saveRoutes(updated)) {
    byId("saved-routes").querySelector(`[data-move="${line}/${offset}"]`).focus();
    routeMessage(`Route ${line} moved to position ${destination + 1}.`);
  }
}

function renderSavedRoutes() {
  byId("saved-routes").replaceChildren(...routes.map((line, index) => {
    const row = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = line;
    const controls = document.createElement("div");
    controls.className = "controls";
    for (const [offset, arrow, direction] of [[-1, "↑", "up"], [1, "↓", "down"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = arrow;
      button.dataset.move = `${line}/${offset}`;
      button.setAttribute("aria-label", `Move route ${line} ${direction}`);
      button.setAttribute("aria-disabled", String(index + offset < 0 || index + offset >= routes.length));
      button.addEventListener("click", () => moveRoute(line, offset));
      controls.append(button);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove route ${line}`);
    remove.addEventListener("click", () => {
      if (saveRoutes(routes.filter((route) => route !== line))) {
        byId("route-query").focus();
        routeMessage(`Route ${line} removed.`);
      }
    });
    controls.append(remove);
    row.append(label, controls);
    return row;
  }));
  const picker = byId("startup-route");
  picker.replaceChildren(new Option("First saved route", ""),
    ...routes.map((line) => new Option(`Route ${line}`, line)),
    new Option("Nearby stops", "nearby"));
  picker.value = startup;
}

function saveRoutes(updated, initialRoute = startup) {
  const nextStartup = initialRoute === "nearby" || updated.includes(initialRoute) ? initialRoute : "";
  try {
    localStorage.setItem(ROUTES_KEY, JSON.stringify({routes: updated, startup: nextStartup}));
  } catch {
    routeMessage("Your browser blocked saving routes.");
    return false;
  }
  routes = updated;
  startup = nextStartup;
  const changeBoard = mode !== "nearby" && !routes.includes(mode);
  if (changeBoard) mode = startup || (routes[0] ?? "nearby");
  renderTabs();
  renderSavedRoutes();
  renderRouteResults();
  if (changeBoard) loadBoard();
  return true;
}

byId("startup-route").addEventListener("change", (event) => {
  if (saveRoutes(routes, event.target.value)) routeMessage("Startup view saved.");
  else event.target.value = startup;
});

function renderRouteResults() {
  byId("route-results").replaceChildren(...routeResults.map(({line, endpoints}) => {
    const row = document.createElement("li");
    const details = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = line;
    details.append(name);
    for (const pair of endpoints) {
      const label = document.createElement("p");
      label.className = "muted";
      label.textContent = pair.join(" ↔ ");
      details.append(label);
    }
    const add = document.createElement("button");
    add.type = "button";
    add.disabled = routes.includes(line);
    add.textContent = add.disabled ? "Added" : "Add";
    add.setAttribute("aria-label", `${add.textContent} route ${line}`);
    add.addEventListener("click", () => {
      if (saveRoutes([...routes, line])) {
        byId("route-query").focus();
        routeMessage(`Route ${line} added.`);
      }
    });
    row.append(details, add);
    return row;
  }));
}

byId("route-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = byId("route-query");
  const q = input.value.trim();
  if (!q) {
    routeMessage("Enter a bus route number or destination.");
    return;
  }
  const {signal} = settingsRequest;
  const button = byId("search-routes");
  if (button.disabled) return;
  input.disabled = button.disabled = true;
  routeResults = [];
  renderRouteResults();
  routeMessage("Searching TfL bus routes…");
  try {
    const data = await getJSON(`/api/bus-routes?${new URLSearchParams({q})}`, signal);
    if (!signal.aborted && ui.dialog.open) {
      routeResults = data.routes;
      renderRouteResults();
      routeMessage(routeResults.length ? "" : "No matching TfL bus routes.");
    }
  } catch (error) {
    if (!signal.aborted) routeMessage(error.message);
  } finally {
    if (!signal.aborted) input.disabled = button.disabled = false;
  }
});

function showHomeMethod() {
  const usePostcode = byId("home-method").value === "postcode";
  byId("coordinate-fields").hidden = byId("coordinate-fields").disabled = usePostcode;
  byId("postcode-fields").hidden = byId("postcode-fields").disabled = !usePostcode;
}

function setPostcodePending(pending) {
  for (const id of ["home-method", "postcode", "save-home", "clear-home"]) {
    byId(id).disabled = pending;
  }
}

byId("settings").addEventListener("click", () => {
  settingsRequest?.abort();
  settingsRequest = new AbortController();
  byId("route-query").value = "";
  byId("route-query").disabled = byId("search-routes").disabled = false;
  routeResults = [];
  renderRouteResults();
  setPostcodePending(false);
  byId("copy-location").disabled = false;
  byId("home-method").value = home?.postcode ? "postcode" : "coordinates";
  byId("postcode").value = home?.postcode ?? "";
  ui.latitude.value = home?.lat ?? "";
  ui.longitude.value = home?.lon ?? "";
  ui.clearHome.hidden = !home;
  homeMessage("");
  routeMessage("");
  renderSavedRoutes();
  showHomeMethod();
  ui.dialog.showModal();
});
byId("close-settings").addEventListener("click", () => ui.dialog.close());
ui.dialog.addEventListener("close", () => {
  if (!ui.dialog.open) settingsRequest?.abort();
});
byId("home-method").addEventListener("change", () => {
  homeMessage("");
  showHomeMethod();
});
byId("copy-location").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const {signal} = settingsRequest;
  button.disabled = true;
  homeMessage("Getting current coordinates…");
  try {
    const current = await locate();
    if (!signal.aborted && ui.dialog.open && byId("home-method").value === "coordinates") {
      ui.latitude.value = current.lat;
      ui.longitude.value = current.lon;
      homeMessage("");
    }
  } catch (error) {
    if (!signal.aborted && byId("home-method").value === "coordinates") homeMessage(error.message);
  } finally {
    if (!signal.aborted) button.disabled = false;
  }
});
ui.clearHome.addEventListener("click", () => {
  try {
    localStorage.removeItem(HOME_KEY);
  } catch {
    homeMessage("Your browser blocked the settings change.");
    return;
  }
  home = null;
  if (locationSource === "Home") position = null;
  ui.dialog.close();
  loadBoard();
});
ui.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const {signal} = settingsRequest;
  let saved = {lat: ui.latitude.valueAsNumber, lon: ui.longitude.valueAsNumber};
  if (byId("home-method").value === "postcode") {
    const postcode = byId("postcode").value.trim();
    setPostcodePending(true);
    homeMessage("Looking up postcode…");
    try {
      saved = await getJSON(`/api/postcode?${new URLSearchParams({postcode})}`, signal);
    } catch (error) {
      if (!signal.aborted) homeMessage(error.message);
      return;
    } finally {
      if (!signal.aborted) setPostcodePending(false);
    }
    if (signal.aborted || !ui.dialog.open) return;
  }
  try {
    localStorage.setItem(HOME_KEY, JSON.stringify(saved));
  } catch {
    homeMessage("Your browser blocked saving home.");
    return;
  }
  home = saved;
  position = home;
  preferences.delete("nearby");
  locationSource = "Home";
  ui.dialog.close();
  loadBoard();
});

function updateClock() {
  byId("clock").textContent = londonClock.format(new Date());
}
updateClock();
renderTabs();
setInterval(updateClock, 1000);
setInterval(() => {
  if (!document.hidden && !ui.dialog.open && !ui.stop.hidden && !ui.refresh.disabled) loadArrivals();
}, 30000);
loadBoard();
