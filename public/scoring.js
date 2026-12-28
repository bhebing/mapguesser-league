const EARTH_RADIUS_KM = 6371;
const MAX_SCORE = 5000;
const WORLD_SCALE_KM = 1492.7;

const toRadians = (degrees) => (degrees * Math.PI) / 180;

/** Great-circle distance between two { lat, lng } points. */
export function distanceKm(a, b) {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function scoreFor(km, scaleKm = WORLD_SCALE_KM) {
  return Math.round(MAX_SCORE * Math.exp(-km / scaleKm));
}
