import { apiKey } from "/config.js";
import { distanceKm } from "/scoring.js";

const SEARCH_RADIUS_M = 1000;
const WORLD_VIEW = { center: { lat: 20, lng: 0 }, zoom: 1 };

const $ = (selector) => document.querySelector(selector);
const screen = $("#screen");
const hud = $("#hud");
const panel = $("aside");
const statusLine = $("#status");
const button = $("#action");
const playButton = $("#play");
const timer = $("#timer");

let map, panorama, streetView, guessMarker, answerMarker, line;
let settings;
let gameId = null;
let results = [];
let round = null; // { number, answer, pano, pin, deadline, phase }
let countdown;

const formatKm = (km) =>
  km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km).toLocaleString("en")} km`;
const formatPoints = (points) => points.toLocaleString("en");

async function api(path, body) {
  const response = await fetch(`/api/${path}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body && JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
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

/** Shows a button that repeats a step that failed, for example without a connection. */
function offerRetry(message, retry) {
  statusLine.textContent = message;
  button.textContent = "Try again";
  button.disabled = false;
  button.onclick = retry;
}

async function playRound() {
  clearInterval(countdown);
  round = null;
  panel.classList.remove("revealed");
  button.disabled = true;
  button.textContent = "Guess";
  statusLine.textContent = "Loading…";
  timer.textContent = "";
  timer.classList.remove("urgent");
  $("#to-start").disabled = true;
  for (const item of [guessMarker, answerMarker, line]) item.setMap(null);
  map.setCenter(WORLD_VIEW.center);
  map.setZoom(WORLD_VIEW.zoom);
  panorama.setVisible(false);

  try {
    const { number, candidates } = await api(`games/${gameId}/round`);
    $("#round").textContent = `Spot ${number} of ${settings.rounds}`;
    const spot = await findSpot(candidates);
    await api(`games/${gameId}/start`, { number, candidate: spot.candidate });

    round = { number, ...spot, pin: null, phase: "guessing" };
    panorama.setPano(spot.pano);
    // The same direction for everyone, derived from the location.
    panorama.setPov({ heading: Math.abs(spot.answer.lng * 1000) % 360, pitch: 0 });
    panorama.setZoom(0);
    panorama.setVisible(true);
    $("#to-start").disabled = false;
    statusLine.textContent = "Click the map to place your guess.";
    button.onclick = submit;
    startCountdown();
  } catch (error) {
    console.error(error);
    offerRetry("Could not load this spot.", playRound);
  }
}

function startCountdown() {
  if (settings.secondsPerSpot === null) return;
  round.deadline = Date.now() + settings.secondsPerSpot * 1000;
  const tick = () => {
    const seconds = Math.max(0, Math.ceil((round.deadline - Date.now()) / 1000));
    timer.textContent = seconds;
    timer.classList.toggle("urgent", seconds <= 10);
    if (seconds === 0) submit();
  };
  tick();
  countdown = setInterval(tick, 200);
}

async function submit() {
  if (!["guessing", "failed"].includes(round?.phase)) return;
  clearInterval(countdown);
  round.phase = "submitting";
  button.disabled = true;
  statusLine.textContent = "Submitting…";
  const { number, pin, answer } = round;
  const distance = pin && distanceKm(pin, answer);

  try {
    const result = await api(`games/${gameId}/guess`, { number, pin, distance });
    results.push({ ...result, distance });
    reveal(result, distance);
  } catch (error) {
    console.error(error);
    round.phase = "failed";
    offerRetry("Could not submit your guess.", submit);
  }
}

function reveal(result, distance) {
  round.phase = "revealed";
  panel.classList.add("revealed");
  answerMarker.setPosition(round.answer);
  answerMarker.setMap(map);

  const bounds = new google.maps.LatLngBounds();
  bounds.extend(round.answer);
  if (round.pin) {
    line.setPath([round.pin, round.answer]);
    line.setMap(map);
    bounds.extend(round.pin);
  }
  // Wait for the panel to finish growing so both pins fit.
  const shown = round;
  setTimeout(() => {
    if (round !== shown) return;
    if (round.pin) map.fitBounds(bounds);
    else {
      map.setCenter(round.answer);
      map.setZoom(4);
    }
  }, 200);

  $("#total").textContent = `${formatPoints(result.total)} points`;
  if (distance === null) statusLine.textContent = "Time is up, no pin placed: 0 points";
  else if (result.late) statusLine.textContent = "Submitted too late: 0 points";
  else statusLine.textContent = `${formatKm(distance)} away: ${formatPoints(result.score)} points`;
  button.textContent = result.finished ? "See results" : "Next spot";
  button.onclick = result.finished ? showResults : playRound;
  button.disabled = false;
}

function addRow(section, cells) {
  const row = section.insertRow();
  for (const cell of cells) row.insertCell().textContent = cell;
}

function showResults() {
  const [body] = $("#results").tBodies;
  const foot = $("#results").tFoot;
  body.replaceChildren();
  foot.replaceChildren();
  results.forEach(({ distance, seconds, score }, i) => {
    addRow(body, [i + 1, distance === null ? "No pin" : formatKm(distance), `${Math.round(seconds)} s`, formatPoints(score)]);
  });
  const time = results.reduce((sum, { seconds }) => sum + seconds, 0);
  const total = results.at(-1).total;
  addRow(foot, ["Total", "", `${Math.round(time)} s`, formatPoints(total)]);

  $("#title").textContent = `${formatPoints(total)} points`;
  $("#intro").textContent = `Out of ${formatPoints(settings.rounds * 5000)}. New spots open at midnight.`;
  $("#results").hidden = false;
  playButton.textContent = "Play again";
  hud.hidden = panel.hidden = true;
  screen.hidden = false;
  panorama.setVisible(false);
}

async function startGame() {
  playButton.disabled = true;
  try {
    gameId = (await api("games", {})).id;
    results = [];
    $("#total").textContent = "0 points";
    screen.hidden = true;
    hud.hidden = panel.hidden = false;
    playRound();
  } catch (error) {
    console.error(error);
    $("#intro").textContent = "Could not start a game. Please try again.";
  } finally {
    playButton.disabled = false;
  }
}

function createMaps() {
  map = new google.maps.Map($("#map"), {
    ...WORLD_VIEW,
    clickableIcons: false,
    streetViewControl: false,
    mapTypeControl: false,
    fullscreenControl: false,
    draggableCursor: "crosshair",
  });
  // One panorama object is reused for every round, which limits billable loads.
  panorama = new google.maps.StreetViewPanorama($("#panorama"), {
    addressControl: false,
    showRoadLabels: false,
    fullscreenControl: false,
    motionTracking: false,
    motionTrackingControl: false,
    enableCloseButton: false,
    clickToGo: settings.moving,
    linksControl: settings.moving,
    keyboardShortcuts: settings.moving && settings.zooming,
    scrollwheel: settings.zooming,
    zoomControl: settings.zooming,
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
    if (round?.phase !== "guessing") return;
    round.pin = latLng.toJSON();
    guessMarker.setPosition(round.pin);
    guessMarker.setMap(map);
    button.disabled = false;
  });
  $("#to-start").addEventListener("click", () => round && panorama.setPano(round.pano));
  playButton.addEventListener("click", startGame);
}

window.initGame = async () => {
  try {
    settings = await api("today");
    createMaps();
    const limit = settings.secondsPerSpot === null ? "no time limit" : `${settings.secondsPerSpot} seconds each`;
    $("#title").textContent = settings.league;
    $("#intro").textContent = `Today: ${settings.rounds} spots on the ${settings.map} map, ${limit}.`;
    playButton.hidden = false;
  } catch (error) {
    console.error(error);
    $("#intro").textContent = "Could not load today's game.";
  }
};

function showFatal(message) {
  $("#intro").textContent = message;
  playButton.hidden = true;
  screen.hidden = false;
}

window.gm_authFailure = () =>
  showFatal("Google rejected the API key. Check billing and key restrictions.");

const script = document.createElement("script");
script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&v=weekly&loading=async&callback=initGame`;
script.onerror = () => showFatal("Could not load Google Maps.");
document.head.append(script);
