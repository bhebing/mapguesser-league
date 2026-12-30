// Small helpers shared by the screens and the game.

export const $ = (selector) => document.querySelector(selector);

/**
 * Creates an element. `props` sets attributes, with `text` for the text,
 * `class` for classes and `on<event>` for event handlers. Children can be
 * elements, text or nothing.
 */
export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") element.textContent = value;
    else if (key === "class") element.className = value;
    else if (key.startsWith("on")) element.addEventListener(key.slice(2), value);
    else if (key in element && typeof value !== "string") element[key] = value;
    else element.setAttribute(key, value === true ? "" : value);
  }
  element.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function api(path, body) {
  const response = await fetch(`/api/${path}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body && JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({ error: "Server error" }));
  if (!response.ok) throw new ApiError(response.status, data.error);
  return data;
}

const TIME_ZONE = "Europe/Amsterdam";

export const formatKm = (km) =>
  km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km).toLocaleString("en")} km`;
export const formatPoints = (points) => points.toLocaleString("en");
export const formatSeconds = (seconds) => `${Math.round(seconds)} s`;

/** "Wednesday 30 December" */
export const formatDay = (ms) =>
  new Date(ms).toLocaleDateString("en-GB", { timeZone: TIME_ZONE, weekday: "long", day: "numeric", month: "long" });

const timeOf = (ms) =>
  new Date(ms).toLocaleTimeString("en-GB", { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit" });

/** "Wednesday 30 December", with the time when it is not midnight: "Wednesday 30 December, 14:05". */
export const formatOpens = (ms) => (timeOf(ms) === "00:00" ? formatDay(ms) : `${formatDay(ms)}, ${timeOf(ms)}`);

/** Closing at midnight belongs to the day before: "the end of Wednesday 30 December". */
export const formatCloses = (ms) => (timeOf(ms) === "00:00" ? `the end of ${formatDay(ms - 1)}` : formatOpens(ms));

/** A table with a caption; rows are { cells, me }. */
export function table(caption, headings, rows) {
  return h(
    "table",
    {},
    h("caption", { text: caption }),
    h("thead", {}, h("tr", {}, headings.map((heading) => h("th", { text: heading })))),
    h(
      "tbody",
      {},
      rows.map(({ cells, me }) => h("tr", { class: me ? "me" : null }, cells.map((cell) => h("td", { text: String(cell) })))),
    ),
  );
}

/** "World map · 5 rounds of 1 day · 5 spots of 60 s · no moving" */
export function describeSettings(league) {
  const days = league.roundDays === 1 ? "1 day" : `${league.roundDays} days`;
  const rounds = league.rounds === 1 ? `1 round of ${days}` : `${league.rounds} rounds of ${days}`;
  const time = league.secondsPerSpot === null ? "no time limit" : `${league.secondsPerSpot} s`;
  const spots = `${league.spotsPerRound} ${league.spotsPerRound === 1 ? "spot" : "spots"} of ${time}`;
  return [`${league.mapName} map`, rounds, spots, movementText(league)].join(" · ");
}

export function movementText({ moving, panning, zooming }) {
  if (moving && panning && zooming) return "moving, panning and zooming allowed";
  if (!moving && !panning && !zooming) return "no moving, panning or zooming";
  const off = [!moving && "moving", !panning && "panning", !zooming && "zooming"].filter(Boolean);
  return `no ${off.join(" or ")}`;
}
