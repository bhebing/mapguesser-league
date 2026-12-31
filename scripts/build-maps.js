// Builds src/maps.json: the places of every map, from GeoNames town data,
// checked for Google Street View imagery.
//
//   bun scripts/build-maps.js             needs STREET_VIEW_BUILD_KEY in .env
//   bun scripts/build-maps.js --no-check  skips the imagery check (for trying it out)
//
// Downloads go to .cache/geonames; imagery answers are kept in
// .cache/streetview.json, so running it again only asks about new places.
// Town data: GeoNames (https://www.geonames.org), CC BY 4.0.
import { existsSync, mkdirSync } from "node:fs";
import { distanceKm } from "../public/scoring.js";
import { LANDMARKS } from "./landmarks.js";

const ROOT = new URL("..", import.meta.url).pathname;
const CACHE = `${ROOT}.cache`;
const GEONAMES = `${CACHE}/geonames`;
const IMAGERY_CACHE = `${CACHE}/streetview.json`;
const OUTPUT = `${ROOT}src/maps.json`;
const CHECK = !process.argv.includes("--no-check");
const KEY = Bun.env.STREET_VIEW_BUILD_KEY?.trim();

// Countries where Google has Street View. The imagery check drops those
// where too few places turn out to have it.
const COUNTRIES = `
  AD AL AT BA BE BG CH CZ DE DK EE ES FI FO FR GB GR HR HU IE IS IT LI LT LU LV
  ME MK MT NL NO PL PT RO RS RU SE SI SK SM UA
  AR BM BO BR CA CL CO CR CW DO EC GT JM MX PA PE PR PY US UY VI
  AE BD BT HK ID IL IN JO JP KG KH KR KZ LA LB LK MN MO MY NP OM PH QA SG TH TR TW VN
  BW EG GH KE LS MG NA NG RW SN SZ TN TZ UG ZA ZW
  AS AU FJ GU MP NZ
`.trim().split(/\s+/);

// Names that differ from GeoNames. The map id comes from the name, so these
// also keep ids that leagues already use.
const NAMES = { NL: "Netherlands" };

const CONTINENTS = {
  europe: ["EU", "Europe"],
  asia: ["AS", "Asia"],
  africa: ["AF", "Africa"],
  "north-america": ["NA", "North America"],
  "south-america": ["SA", "South America"],
  oceania: ["OC", "Oceania"],
};

// Maps that leagues may already use; they are kept even with few places.
const KEEP = new Set(["world", "europe", "netherlands"]);
const MIN_PLACES = 40;

const KINDS = {
  // target places, minimum km between places, km from a place a spot may start,
  // smallest town, how far the imagery may be from the town (m)
  country: { target: 300, spacingKm: 2, spreadKm: 1, minPopulation: 1000, radiusM: 1000 },
  // A small country (few towns of 1,000) also gets villages of 500.
  smallCountry: { target: 300, spacingKm: 1, spreadKm: 1, minPopulation: 500, radiusM: 1000 },
  continent: { target: 500, spacingKm: 30, spreadKm: 1, minPopulation: 15000, radiusM: 1000 },
  world: { target: 800, spacingKm: 80, spreadKm: 1, minPopulation: 15000, radiusM: 1000 },
  landmarks: { target: Infinity, spacingKm: 0, spreadKm: 0.2, minPopulation: 0, radiusM: 250 },
};

async function download(file) {
  const path = `${GEONAMES}/${file}`;
  if (existsSync(path)) return path;
  console.log(`Downloading ${file}…`);
  const response = await fetch(`https://download.geonames.org/export/dump/${file}`);
  if (!response.ok) throw new Error(`Download of ${file} failed: ${response.status}`);
  await Bun.write(path, response);
  return path;
}

async function loadTowns() {
  mkdirSync(GEONAMES, { recursive: true });
  const zip = await download("cities500.zip");
  if (!existsSync(`${GEONAMES}/cities500.txt`)) {
    const unzip = Bun.spawnSync(["unzip", "-o", "-q", zip, "-d", GEONAMES]);
    if (unzip.exitCode !== 0) throw new Error(`unzip failed: ${unzip.stderr}`);
  }
  const countries = new Map();
  for (const line of (await Bun.file(await download("countryInfo.txt")).text()).split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const cols = line.split("\t");
    countries.set(cols[0], { name: cols[4], continent: cols[8] });
  }
  const towns = [];
  for (const line of (await Bun.file(`${GEONAMES}/cities500.txt`).text()).split("\n")) {
    if (!line) continue;
    const cols = line.split("\t");
    // Populated places only: P is the feature class for cities, towns and villages.
    if (cols[6] !== "P") continue;
    towns.push({ lat: Number(cols[4]), lng: Number(cols[5]), country: cols[8], population: Number(cols[14]) || 0 });
  }
  return { countries, towns };
}

/** A repeatable random generator, so a map comes out the same each run. */
function seeded(text) {
  let seed = [...text].reduce((hash, char) => (Math.imul(hash, 31) + char.charCodeAt(0)) | 0, 7);
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How much more often a town comes up: the square root of its population. */
const weightOf = (population) => Math.max(1, Math.round(Math.sqrt(population)));

/**
 * Picks up to `count` towns at random, bigger ones more likely, and none
 * closer than `spacingKm` to one picked before.
 */
function pick(towns, count, spacingKm, random) {
  const ordered = towns
    .map((town) => ({ town, key: random() ** (1 / weightOf(town.population)) }))
    .sort((a, b) => b.key - a.key)
    .map(({ town }) => town);
  const picked = [];
  const cells = new Map(); // grid of about spacingKm, to find neighbours quickly
  const cellOf = (lat, lng) => [Math.floor(lat / (spacingKm / 111)), Math.floor(lng / (spacingKm / 111))];
  for (const town of ordered) {
    if (picked.length >= count) break;
    if (spacingKm > 0) {
      const [row, col] = cellOf(town.lat, town.lng);
      const near = [];
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -2; dc <= 2; dc++) near.push(...(cells.get(`${row + dr},${col + dc}`) ?? []));
      }
      if (near.some((other) => distanceKm(other, town) < spacingKm)) continue;
      const key = `${row},${col}`;
      cells.set(key, [...(cells.get(key) ?? []), town]);
    }
    picked.push(town);
  }
  return picked;
}

const imagery = existsSync(IMAGERY_CACHE) ? await Bun.file(IMAGERY_CACHE).json() : {};

/** Where official Google imagery is near the point, or null. Free per Google's pricing. */
async function findImagery({ lat, lng }, radiusM) {
  const id = `${lat.toFixed(4)},${lng.toFixed(4)},${radiusM}`;
  if (id in imagery) return imagery[id];
  const url = new URL("https://maps.googleapis.com/maps/api/streetview/metadata");
  // Only Google's own imagery, as in the game; otherwise the nearest panorama is
  // often a visitor's photo, especially at famous places.
  url.search = new URLSearchParams({ location: `${lat},${lng}`, radius: radiusM, source: "google", key: KEY });
  const response = await fetch(url);
  const data = await response.json();
  if (data.status === "OK" && data.copyright?.includes("Google")) {
    imagery[id] = { lat: data.location.lat, lng: data.location.lng };
  } else if (data.status === "OK" || data.status === "ZERO_RESULTS") {
    imagery[id] = null;
  } else {
    throw new Error(`Street View metadata: ${data.status} ${data.error_message ?? ""}`);
  }
  return imagery[id];
}

/** Keeps places with imagery, moved to the imagery, until `count` are found. */
async function withImagery(places, count, radiusM) {
  if (!CHECK) return places.slice(0, count);
  const found = new Array(places.length).fill(undefined);
  let next = 0;
  // A few requests at a time; stops early once enough places are found.
  const worker = async () => {
    while (next < places.length && found.filter(Boolean).length < count) {
      const i = next++;
      const spot = await findImagery(places[i], radiusM);
      found[i] = spot ? { ...places[i], lat: spot.lat, lng: spot.lng } : null;
    }
  };
  await Promise.all(Array.from({ length: 12 }, worker));
  return found.filter(Boolean).slice(0, count);
}

/** How strictly a map scores: a tenth of its typical largest distance. */
function scaleOf(places) {
  const sample = places.slice(0, 200);
  const distances = [];
  for (let i = 0; i < sample.length; i++) {
    for (let j = i + 1; j < sample.length; j++) distances.push(distanceKm(sample[i], sample[j]));
  }
  distances.sort((a, b) => a - b);
  const typicalMax = distances[Math.floor(distances.length * 0.95)] ?? 100;
  return Math.round(Math.max(typicalMax / 10, 5) * 10) / 10;
}

const slug = (name) =>
  name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

async function build() {
  if (CHECK && !KEY) {
    console.error("Set STREET_VIEW_BUILD_KEY in .env, or run with --no-check. See README.md.");
    process.exit(1);
  }
  const { countries, towns } = await loadTowns();
  const covered = new Set(COUNTRIES);
  const jobs = [];

  const big = towns.filter((town) => covered.has(town.country) && town.population >= KINDS.world.minPopulation);
  jobs.push({ id: "world", name: "World", group: "regions", kind: "world", towns: big });
  for (const [id, [code, name]] of Object.entries(CONTINENTS)) {
    // GeoNames puts all of Russia in Europe; Europe ends at the Urals.
    const inside = big.filter(
      (town) => countries.get(town.country)?.continent === code && !(id === "europe" && town.lng > 60),
    );
    jobs.push({ id, name, group: "regions", kind: "continent", towns: inside });
  }
  for (const code of COUNTRIES) {
    const name = NAMES[code] ?? countries.get(code)?.name;
    if (!name) throw new Error(`Unknown country code ${code}`);
    const all = towns.filter((town) => town.country === code);
    const towns1000 = all.filter((town) => town.population >= KINDS.country.minPopulation);
    const kind = towns1000.length >= 150 ? "country" : "smallCountry";
    const inside = all.filter((town) => town.population >= KINDS[kind].minPopulation);
    jobs.push({ id: slug(name), name, group: "countries", kind, towns: inside });
  }
  jobs.push({
    id: "famous-places",
    name: "Famous places",
    group: "landmarks",
    kind: "landmarks",
    towns: LANDMARKS.map(([, lat, lng]) => ({ lat, lng, population: 1 })),
  });

  const maps = {};
  for (const job of jobs) {
    const kind = KINDS[job.kind];
    // Picks extra, because some places turn out to have no imagery.
    const candidates = pick(job.towns, Math.ceil(Math.min(kind.target, job.towns.length) * 1.6), kind.spacingKm, seeded(job.id));
    const places = await withImagery(candidates, kind.target, kind.radiusM);
    const kept = places.length >= MIN_PLACES || KEEP.has(job.id);
    console.log(`${kept ? "  " : "- "}${job.name}: ${places.length} of ${candidates.length} places`);
    if (!kept) continue;
    maps[job.id] = {
      name: job.name,
      group: job.group,
      scaleKm: scaleOf(places),
      spreadKm: kind.spreadKm,
      places: places.map(({ lat, lng, population }) => [
        Math.round(lat * 1e4) / 1e4,
        Math.round(lng * 1e4) / 1e4,
        weightOf(population),
      ]),
    };
    if (CHECK) await Bun.write(IMAGERY_CACHE, JSON.stringify(imagery));
  }
  await Bun.write(OUTPUT, `${JSON.stringify(maps)}\n`);
  console.log(`Wrote ${Object.keys(maps).length} maps to src/maps.json${CHECK ? "" : " (imagery not checked)"}.`);
}

await build();
