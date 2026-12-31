// Playing a round: Street View with a guess map, one spot after another.
import { distanceKm } from "/scoring.js";
import { $, api, formatKm, formatPoints } from "/ui.js";

const SEARCH_RADIUS_M = 1000;
// The inhabited part of the world, for World and as a fallback.
const WORLD_BOUNDS = { south: -45, west: -130, north: 65, east: 150 };

const hud = $("#hud");
const panel = $("aside");
const blocker = $("#blocker");
const statusLine = $("#status");
const button = $("#action");
const timer = $("#timer");

let map, panorama, streetView, guessMarker, answerMarker, line;
let game = null; // { id, league, onExit }
let spot = null; // { number, answer, pano, pin, deadline, phase }
let countdown;

/** Loads Google Maps once (also for the round recap); every load counts towards the quota, so only when playing. */
export function loadGoogleMaps(mapsKey) {
  if (window.google?.maps?.Map) return;
  return new Promise((resolve, reject) => {
    window.onMapsLoaded = resolve;
    const script = document.createElement("script");
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(mapsKey)}&v=weekly&loading=async&callback=onMapsLoaded`;
    script.onerror = () => {
      script.remove();
      reject(new Error("Could not load Google Maps"));
    };
    document.head.append(script);
  });
}

function createMaps() {
  map = new google.maps.Map($("#map"), {
    center: { lat: 20, lng: 0 },
    zoom: 2,
    isFractionalZoomEnabled: true,
    clickableIcons: false,
    streetViewControl: false,
    mapTypeControl: false,
    fullscreenControl: false,
    draggableCursor: "crosshair",
  });
  // One panorama object is reused for every spot, which limits billable loads.
  panorama = new google.maps.StreetViewPanorama($("#panorama"), {
    addressControl: false,
    showRoadLabels: false,
    fullscreenControl: false,
    motionTracking: false,
    motionTrackingControl: false,
    enableCloseButton: false,
    // Keep the controls away from the guess panel in the bottom right.
    panControlOptions: { position: google.maps.ControlPosition.LEFT_CENTER },
    zoomControlOptions: { position: google.maps.ControlPosition.LEFT_CENTER },
    visible: false,
  });
  streetView = new google.maps.StreetViewService();
  guessMarker = new google.maps.Marker({ label: "?" });
  answerMarker = new google.maps.Marker({ label: "★" });
  line = new google.maps.Polyline({ strokeWeight: 2 });

  map.addListener("click", ({ latLng }) => {
    if (spot?.phase !== "guessing") return;
    spot.pin = latLng.toJSON();
    guessMarker.setPosition(spot.pin);
    guessMarker.setMap(map);
    button.disabled = false;
  });
  $("#to-start").addEventListener("click", () => spot && panorama.setPano(spot.pano));
  $("#pause").addEventListener("click", pause);
  // Without panning, the blocker covers Street View; the wheel can still zoom if allowed.
  blocker.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      if (!game?.league.zooming) return;
      const zoom = panorama.getZoom() + (event.deltaY < 0 ? 0.5 : -0.5);
      panorama.setZoom(Math.min(4, Math.max(0, zoom)));
    },
    { passive: false },
  );
}

/** Applies the league's rules for moving, panning and zooming. */
function applyRules({ moving, panning, zooming }) {
  panorama.setOptions({
    clickToGo: moving,
    linksControl: moving,
    panControl: panning,
    zoomControl: zooming && panning,
    scrollwheel: zooming,
    // Arrow keys move and turn, and +/- zoom, so only with everything allowed.
    keyboardShortcuts: moving && panning && zooming,
    disableDoubleClickZoom: !zooming,
  });
  blocker.hidden = panning;
  $("#to-start").hidden = !moving;
}

/** First start point with imagery. Everyone tries them in the same order. */
async function findSpot(candidates) {
  for (const [candidate, location] of candidates.entries()) {
    try {
      const { data } = await streetView.getPanorama({
        location,
        radius: SEARCH_RADIUS_M,
        preference: google.maps.StreetViewPreference.NEAREST,
        sources: [google.maps.StreetViewSource.GOOGLE],
      });
      // Skip isolated panoramas where the player cannot move.
      if (data.links?.length) {
        return { candidate, pano: data.location.pano, answer: data.location.latLng.toJSON() };
      }
    } catch (error) {
      // Only skip points without imagery. On other errors, skipping would give
      // this player a different spot than the others.
      if (!String(error?.code ?? error).includes("ZERO_RESULTS")) throw error;
    }
  }
  throw new Error("No Street View imagery found");
}

/**
 * Shows the map's area as it fits the guess map when it is large (on hover), so
 * the small map shows its middle. Computed, because fitBounds would fit the small size.
 */
function showStartView() {
  const { south, west, north, east } = game.league.bounds ?? WORLD_BOUNDS;
  // Keep in step with the large size of aside in style.css, minus status and button.
  const width = Math.min(960, innerWidth * 0.65) - 16;
  const height = Math.min(720, innerHeight * 0.7) - 90;
  const y = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const lngSpan = Math.max(0.05, (east - west + 360) % 360 || 360);
  const ySpan = Math.max(0.001, y(north) - y(south));
  const margin = 1.2;
  const zoom = Math.min(
    Math.log2((width * 360) / (256 * lngSpan * margin)),
    Math.log2((height * 2 * Math.PI) / (256 * ySpan * margin)),
    12,
  );
  const midY = (y(north) + y(south)) / 2;
  map.setCenter({ lat: (Math.atan(Math.exp(midY)) * 360) / Math.PI - 90, lng: west + lngSpan / 2 });
  map.setZoom(Math.max(1, Math.floor(zoom * 4) / 4));
}

/** Back to the league page, to resume later. The clock of a started spot keeps running. */
function pause() {
  const running = spot?.phase === "guessing" && spot.deadline;
  if (running && !confirm("The clock of this spot keeps running while you are away. Pause anyway?")) return;
  exit(running ? "Paused. The clock of your current spot is still running." : "Paused. Resume whenever you like.");
}

/** Back to the league page: when done, or when the round closed or was restarted. */
function exit(message) {
  clearInterval(countdown);
  spot = null;
  panorama?.setVisible(false);
  hud.hidden = panel.hidden = blocker.hidden = true;
  const { onExit } = game ?? {};
  game = null;
  onExit?.(message);
}

const EXIT_MESSAGES = {
  404: "This round was restarted. You can play it again with new spots.",
  410: "This round has closed.",
};

/** Handles an API error: some mean the game is over, others can be retried. */
function failed(error, message, retry) {
  console.error(error);
  if ([401, 404, 410].includes(error.status)) return exit(EXIT_MESSAGES[error.status]);
  statusLine.textContent = message;
  button.textContent = "Try again";
  button.disabled = false;
  button.onclick = retry;
}

async function playSpot() {
  clearInterval(countdown);
  spot = null;
  panel.classList.remove("revealed");
  button.disabled = true;
  button.textContent = "Guess";
  statusLine.textContent = "Loading…";
  timer.textContent = "";
  timer.classList.remove("urgent");
  $("#to-start").disabled = true;
  for (const item of [guessMarker, answerMarker, line]) item.setMap(null);
  showStartView();
  panorama.setVisible(false);
  const current = game;

  try {
    const { number, of, candidates, total } = await api(`games/${game.id}/spot`);
    if (game !== current) return; // Paused meanwhile.
    $("#total").textContent = `${formatPoints(total)} points`;
    $("#round").textContent = `Spot ${number} of ${of}`;
    const found = await findSpot(candidates);
    // After a reload the clock of a started spot has kept running.
    const { remainingMs } = await api(`games/${game.id}/start`, {
      number,
      candidate: found.candidate,
      answer: found.answer,
    });
    if (game !== current) return;

    spot = { number, of, ...found, pin: null, phase: "guessing" };
    panorama.setPano(found.pano);
    // The same direction for everyone, derived from the location.
    panorama.setPov({ heading: Math.abs(found.answer.lng * 1000) % 360, pitch: 0 });
    panorama.setZoom(0);
    panorama.setVisible(true);
    $("#to-start").disabled = false;
    statusLine.textContent = "Click the map to place your guess.";
    button.onclick = submit;
    startCountdown(remainingMs);
  } catch (error) {
    if (game !== current) return;
    failed(error, "Could not load this spot.", playSpot);
  }
}

function startCountdown(remainingMs) {
  if (remainingMs === null) return;
  spot.deadline = Date.now() + remainingMs;
  const tick = () => {
    const seconds = Math.max(0, Math.ceil((spot.deadline - Date.now()) / 1000));
    timer.textContent = seconds;
    timer.classList.toggle("urgent", seconds <= 10);
    if (seconds === 0) submit();
  };
  countdown = setInterval(tick, 200);
  tick();
}

async function submit() {
  if (!["guessing", "failed"].includes(spot?.phase)) return;
  clearInterval(countdown);
  spot.phase = "submitting";
  button.disabled = true;
  statusLine.textContent = "Submitting…";
  const { number, pin, answer } = spot;
  const distance = pin && distanceKm(pin, answer);

  try {
    const result = await api(`games/${game.id}/guess`, { number, pin, distance });
    if (!spot) return; // Paused meanwhile; the guess counts.
    reveal(result, distance);
  } catch (error) {
    if (!spot) return; // Already left the game.
    spot.phase = "failed";
    failed(error, "Could not submit your guess.", submit);
  }
}

function reveal(result, distance) {
  spot.phase = "revealed";
  panel.classList.add("revealed");
  answerMarker.setPosition(spot.answer);
  answerMarker.setMap(map);

  const bounds = new google.maps.LatLngBounds();
  bounds.extend(spot.answer);
  if (spot.pin) {
    line.setPath([spot.pin, spot.answer]);
    line.setMap(map);
    bounds.extend(spot.pin);
  }
  // Wait for the panel to finish growing so both pins fit.
  const shown = spot;
  setTimeout(() => {
    if (spot !== shown) return;
    if (spot.pin) map.fitBounds(bounds);
    else {
      map.setCenter(spot.answer);
      map.setZoom(4);
    }
  }, 200);

  $("#total").textContent = `${formatPoints(result.total)} points`;
  if (distance === null) statusLine.textContent = "Time is up, no pin placed: 0 points";
  else if (result.late) statusLine.textContent = "Submitted too late: 0 points";
  else statusLine.textContent = `${formatKm(distance)} away: ${formatPoints(result.score)} points`;
  button.textContent = result.finished ? "See results" : "Next spot";
  button.onclick = result.finished ? () => exit() : playSpot;
  button.disabled = false;
}

/** Starts or continues the player's game in the league's open round. */
export async function play({ league, mapsKey, onExit }) {
  // Loaded here and not earlier, because every map load counts towards the quota.
  if (!map) {
    await loadGoogleMaps(mapsKey);
    createMaps();
  }
  const { id } = await api(`leagues/${league.id}/games`, {});
  game = { id, league, onExit };
  applyRules(league);
  hud.hidden = panel.hidden = false;
  guessMarker.setMap(null);
  playSpot();
}

window.gm_authFailure = () => {
  clearInterval(countdown);
  spot = null;
  hud.hidden = panel.hidden = blocker.hidden = true;
  game?.onExit?.("Google rejected the API key. Check billing and key restrictions.");
  game = null;
};
