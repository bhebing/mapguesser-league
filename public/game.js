import { apiKey } from "/config.js";
import { MAPS, pointNear } from "/maps.js";
import { distanceKm, scoreFor } from "/scoring.js";

// How far from a listed place a round may start.
const SPREAD_KM = 3;

const statusLine = document.querySelector("#status");
const button = document.querySelector("#action");
const mapSelect = document.querySelector("#map-select");
const panel = document.querySelector("aside");

for (const [id, { name }] of Object.entries(MAPS)) {
  mapSelect.add(new Option(name, id));
}

// Places already played in this tab, so they do not repeat until all are used.
const played = new Set();

function pickPlace(places) {
  let fresh = places.filter((place) => !played.has(place.join()));
  if (fresh.length === 0) {
    places.forEach((place) => played.delete(place.join()));
    fresh = places;
  }
  const place = fresh[Math.floor(Math.random() * fresh.length)];
  played.add(place.join());
  return place;
}

let map, panorama, streetView;
let answer = null;
let roundNumber = 0;
let scaleKm;
let guess = null;
let revealed = false;
let guessMarker, answerMarker, line;

const between = (min, max) => min + Math.random() * (max - min);

async function findLocation(places, attempts = 10) {
  for (let i = 0; i < attempts; i++) {
    try {
      const { data } = await streetView.getPanorama({
        location: pointNear(pickPlace(places), SPREAD_KM),
        radius: 1000,
        sources: [google.maps.StreetViewSource.GOOGLE],
      });
      // Skip isolated panoramas where the player cannot move.
      if (data.links?.length) return data.location;
    } catch {
      // No imagery near this point; try another one.
    }
  }
  throw new Error("No Street View location found");
}

async function newRound() {
  revealed = false;
  panel.classList.remove("revealed");
  guess = null;
  button.disabled = true;
  button.textContent = "Guess";
  statusLine.textContent = "Loading…";
  guessMarker.setMap(null);
  answerMarker.setMap(null);
  line.setMap(null);
  map.setCenter({ lat: 20, lng: 0 });
  map.setZoom(1);
  // A newer round (after switching maps) makes older ones stop.
  const round = ++roundNumber;
  const selected = MAPS[mapSelect.value];
  scaleKm = selected.scaleKm;
  answer = null;
  panorama.setVisible(false);

  try {
    const location = await findLocation(selected.places);
    if (round !== roundNumber) return;
    answer = location.latLng.toJSON();
    panorama.setPano(location.pano);
    panorama.setPov({ heading: between(0, 360), pitch: 0 });
    panorama.setZoom(0);
    panorama.setVisible(true);
    statusLine.textContent = "Click the map to place your guess.";
  } catch (error) {
    if (round !== roundNumber) return;
    console.error(error);
    statusLine.textContent = "Could not load a location.";
    button.textContent = "Try again";
    button.disabled = false;
  }
}

function reveal() {
  revealed = true;
  panel.classList.add("revealed");
  const km = distanceKm(guess, answer);
  answerMarker.setPosition(answer);
  answerMarker.setMap(map);
  line.setPath([guess, answer]);
  line.setMap(map);

  const bounds = new google.maps.LatLngBounds();
  bounds.extend(guess);
  bounds.extend(answer);
  // Wait for the panel to finish growing so both pins fit.
  setTimeout(() => revealed && map.fitBounds(bounds), 200);

  statusLine.textContent = `${Math.round(km).toLocaleString("en")} km away: ${scoreFor(km, scaleKm)} points`;
  button.textContent = "Next location";
}

window.initGame = () => {
  map = new google.maps.Map(document.querySelector("#map"), {
    center: { lat: 20, lng: 0 },
    zoom: 1,
    clickableIcons: false,
    streetViewControl: false,
    mapTypeControl: false,
    fullscreenControl: false,
    draggableCursor: "crosshair",
  });
  // One panorama object is reused for every round, which limits billable loads.
  panorama = new google.maps.StreetViewPanorama(document.querySelector("#panorama"), {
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
    if (revealed || !answer) return;
    guess = latLng.toJSON();
    guessMarker.setPosition(guess);
    guessMarker.setMap(map);
    button.disabled = false;
  });

  button.addEventListener("click", () => {
    if (revealed || !answer) newRound();
    else reveal();
  });

  mapSelect.addEventListener("change", newRound);
  mapSelect.disabled = false;

  newRound();
};

window.gm_authFailure = () => {
  statusLine.textContent = "Google rejected the API key. Check billing and key restrictions.";
};

const script = document.createElement("script");
script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&v=weekly&loading=async&callback=initGame`;
script.onerror = () => (statusLine.textContent = "Could not load Google Maps.");
document.head.append(script);
