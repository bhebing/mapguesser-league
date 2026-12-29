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
let home; // Latest home screen data, including the league home.
let gameId = null;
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
  if (!response.ok) {
    // Signed out, the day closed, or an admin restarted it (the game is gone):
    // the home screen shows where things stand.
    if (path !== "home" && [401, 404, 410].includes(response.status)) showHome();
    throw new Error(data.error);
  }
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
    const { number, candidates, total } = await api(`games/${gameId}/round`);
    $("#total").textContent = `${formatPoints(total)} points`;
    $("#round").textContent = `Spot ${number} of ${home.rounds}`;
    const spot = await findSpot(candidates);
    // After a reload the clock of a started spot has kept running.
    const { remainingMs } = await api(`games/${gameId}/start`, { number, candidate: spot.candidate });

    round = { number, ...spot, pin: null, phase: "guessing" };
    panorama.setPano(spot.pano);
    // The same direction for everyone, derived from the location.
    panorama.setPov({ heading: Math.abs(spot.answer.lng * 1000) % 360, pitch: 0 });
    panorama.setZoom(0);
    panorama.setVisible(true);
    $("#to-start").disabled = false;
    statusLine.textContent = "Click the map to place your guess.";
    button.onclick = submit;
    startCountdown(remainingMs);
  } catch (error) {
    console.error(error);
    offerRetry("Could not load this spot.", playRound);
  }
}

function startCountdown(remainingMs) {
  if (remainingMs === null) return;
  round.deadline = Date.now() + remainingMs;
  const tick = () => {
    const seconds = Math.max(0, Math.ceil((round.deadline - Date.now()) / 1000));
    timer.textContent = seconds;
    timer.classList.toggle("urgent", seconds <= 10);
    if (seconds === 0) submit();
  };
  countdown = setInterval(tick, 200);
  tick();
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
    reveal(result, distance);
  } catch (error) {
    console.error(error);
    if (!round) return; // Already back on the home screen.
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
  button.onclick = result.finished ? showHome : playRound;
  button.disabled = false;
}

function addTable(caption, headings, rows) {
  const table = document.createElement("table");
  table.createCaption().textContent = caption;
  const head = table.createTHead().insertRow();
  for (const heading of headings) {
    const cell = document.createElement("th");
    cell.textContent = heading;
    head.append(cell);
  }
  const body = table.createTBody();
  for (const { cells, me } of rows) {
    const row = body.insertRow();
    row.classList.toggle("me", Boolean(me));
    for (const cell of cells) row.insertCell().textContent = cell;
  }
  $("#tables").append(table);
}

const isMe = ({ playerId }) => playerId === home.player.id;
const formatSeconds = (seconds) => `${Math.round(seconds)} s`;

function showTables() {
  $("#tables").replaceChildren();
  if (home.status === "finished") {
    addTable(
      "Your spots today",
      ["Spot", "Distance", "Time", "Points"],
      home.results.map(({ number, distance, seconds, score }) => ({
        cells: [number, distance === null ? "No pin" : formatKm(distance), formatSeconds(seconds), formatPoints(score)],
      })),
    );
  }
  const statusText = { finished: "Played", playing: "Playing", waiting: "Not yet" };
  addTable(
    "Today",
    ["Player", "Time", "Points"],
    home.today.map((entry) => ({
      me: isMe(entry),
      cells:
        entry.total === undefined
          ? [entry.name, "", statusText[entry.status]]
          : [entry.name, formatSeconds(entry.seconds), formatPoints(entry.total)],
    })),
  );
  if (home.lastDay) {
    const date = new Date(home.lastDay.opensAt).toLocaleDateString("en-GB", {
      timeZone: "Europe/Amsterdam",
      weekday: "long",
      day: "numeric",
      month: "long",
    });
    addTable(
      `Result of ${date}`,
      ["Player", "Time", "Points"],
      home.lastDay.ranking.map((entry) => ({
        me: isMe(entry),
        cells: [`${entry.winner ? "🏆 " : ""}${entry.name}`, formatSeconds(entry.seconds), formatPoints(entry.total)],
      })),
    );
    addTable(
      "Standings",
      ["Player", "Wins", "Days", "Points"],
      home.standings.map((entry) => ({
        me: isMe(entry),
        cells: [entry.name, entry.wins, entry.days, formatPoints(entry.points)],
      })),
    );
  }
}

function introText() {
  if (home.status === "finished") {
    const total = home.results.reduce((sum, { score }) => sum + score, 0);
    return `You scored ${formatPoints(total)} of ${formatPoints(home.rounds * 5000)} today. New spots open at midnight.`;
  }
  if (home.status === "playing") return "Your game has started. The clock of an open spot keeps running.";
  const limit = home.secondsPerSpot === null ? "no time limit" : `${home.secondsPerSpot} seconds each`;
  return `Today: ${home.rounds} spots on the ${home.map} map, ${limit}. You have one attempt.`;
}

async function showHome() {
  clearInterval(countdown);
  round = null;
  panorama?.setVisible(false);
  hud.hidden = panel.hidden = true;
  screen.hidden = false;
  try {
    home = await api("home");
  } catch (error) {
    $("#tables").replaceChildren();
    playButton.hidden = $("#account").hidden = true;
    const signedOut = error.message === "Not signed in";
    $("#sign-in").hidden = !signedOut;
    $("#intro").textContent = signedOut
      ? (signInErrors[new URLSearchParams(location.search).get("error")] ?? "Sign in to play.")
      : "Could not load the league. Please reload the page.";
    return;
  }
  history.replaceState(null, "", "/");
  $("#title").textContent = home.league;
  $("#intro").textContent = introText();
  $("#sign-in").hidden = true;
  playButton.hidden = home.status === "finished";
  playButton.textContent = home.status === "playing" ? "Continue" : "Start";
  $("#player").textContent = home.player.name;
  $("#admin").hidden = !home.player.admin;
  $("#account").hidden = false;
  showTables();
}

const signInErrors = {
  "not-invited": "This Google account is not invited to the league.",
  failed: "Signing in did not work. Please try again.",
};

async function startGame() {
  playButton.disabled = true;
  try {
    // Loaded here and not earlier, because every map load counts towards the quota.
    if (!map) {
      await loadGoogleMaps();
      createMaps();
    }
    gameId = (await api("games", {})).id;
    screen.hidden = true;
    hud.hidden = panel.hidden = false;
    playRound();
  } catch (error) {
    console.error(error);
    $("#intro").textContent = "Could not start the game. Please try again.";
  } finally {
    playButton.disabled = false;
  }
}

function loadGoogleMaps() {
  if (window.google?.maps?.Map) return;
  return new Promise((resolve, reject) => {
    window.onMapsLoaded = resolve;
    const script = document.createElement("script");
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(home.mapsKey)}&v=weekly&loading=async&callback=onMapsLoaded`;
    script.onerror = () => {
      script.remove();
      reject(new Error("Could not load Google Maps"));
    };
    document.head.append(script);
  });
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
    clickToGo: home.moving,
    linksControl: home.moving,
    keyboardShortcuts: home.moving && home.zooming,
    scrollwheel: home.zooming,
    zoomControl: home.zooming,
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
}

window.gm_authFailure = () => {
  clearInterval(countdown);
  round = null;
  hud.hidden = panel.hidden = playButton.hidden = true;
  screen.hidden = false;
  $("#intro").textContent = "Google rejected the API key. Check billing and key restrictions.";
};

playButton.addEventListener("click", startGame);
$("#sign-out").addEventListener("click", async () => {
  await api("logout", {}).catch(console.error);
  showHome();
});

showHome();
