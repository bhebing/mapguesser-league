import { apiKey } from "/config.js";
import { distanceKm, scoreFor } from "/scoring.js";

// Rough boxes [south, west, north, east] around areas with good Street View coverage.
const REGIONS = [
  [36, -9, 60, 25], // Europe
  [30, -122, 48, -71], // United States
  [-34, -58, -10, -40], // Brazil and surroundings
  [31, 130, 43, 142], // Japan
  [-38, 115, -20, 153], // Australia
  [-34, 17, -23, 31], // Southern Africa
  [6, 98, 19, 108], // South-East Asia
];

const statusLine = document.querySelector("#status");
const button = document.querySelector("#action");

let map, panorama, streetView;
let answer = null;
let guess = null;
let revealed = false;
let guessMarker, answerMarker, line;

const between = (min, max) => min + Math.random() * (max - min);

async function findLocation(attempts = 20) {
  for (let i = 0; i < attempts; i++) {
    const [south, west, north, east] = REGIONS[Math.floor(Math.random() * REGIONS.length)];
    try {
      const { data } = await streetView.getPanorama({
        location: { lat: between(south, north), lng: between(west, east) },
        radius: 50000,
        sources: [google.maps.StreetViewSource.GOOGLE],
      });
      return data.location;
    } catch {
      // No imagery near this point; try another one.
    }
  }
  throw new Error("No Street View location found");
}

async function newRound() {
  revealed = false;
  guess = null;
  button.disabled = true;
  button.textContent = "Guess";
  statusLine.textContent = "Loading…";
  guessMarker.setMap(null);
  answerMarker.setMap(null);
  line.setMap(null);
  map.setCenter({ lat: 20, lng: 0 });
  map.setZoom(1);

  try {
    const location = await findLocation();
    answer = location.latLng.toJSON();
    panorama.setPano(location.pano);
    panorama.setPov({ heading: between(0, 360), pitch: 0 });
    panorama.setZoom(0);
    panorama.setVisible(true);
    statusLine.textContent = "Click the map to place your guess.";
  } catch (error) {
    console.error(error);
    statusLine.textContent = "Could not load a location.";
    button.textContent = "Try again";
    button.disabled = false;
    answer = null;
  }
}

function reveal() {
  revealed = true;
  const km = distanceKm(guess, answer);
  answerMarker.setPosition(answer);
  answerMarker.setMap(map);
  line.setPath([guess, answer]);
  line.setMap(map);

  const bounds = new google.maps.LatLngBounds();
  bounds.extend(guess);
  bounds.extend(answer);
  map.fitBounds(bounds);

  statusLine.textContent = `${Math.round(km).toLocaleString("en")} km away: ${scoreFor(km)} points`;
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

  newRound();
};

window.gm_authFailure = () => {
  statusLine.textContent = "Google rejected the API key. Check billing and key restrictions.";
};

const script = document.createElement("script");
script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&v=weekly&loading=async&callback=initGame`;
script.onerror = () => (statusLine.textContent = "Could not load Google Maps.");
document.head.append(script);
