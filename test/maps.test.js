import { expect, test } from "bun:test";
import { distanceKm, scoreFor } from "../public/scoring.js";
import { openDatabase } from "../src/db.js";
import { createLeagues } from "../src/league.js";
import { MAPS, pointNear } from "../src/maps.js";
import { createPlayers } from "../src/players.js";

test("every map has enough unique, valid places", () => {
  for (const [id, map] of Object.entries(MAPS)) {
    expect(id).toMatch(/^[a-z0-9-]+$/);
    expect(["regions", "countries", "landmarks"]).toContain(map.group);
    expect(map.name.length).toBeGreaterThan(0);
    expect(map.scaleKm).toBeGreaterThanOrEqual(5);
    expect(map.spreadKm).toBeGreaterThan(0);
    expect(map.places.length).toBeGreaterThanOrEqual(30);
    expect(new Set(map.places.map(([lat, lng]) => `${lat},${lng}`)).size).toBe(map.places.length);
    for (const [lat, lng, weight] of map.places) {
      expect(Math.abs(lat)).toBeLessThan(90);
      expect(Math.abs(lng)).toBeLessThanOrEqual(180);
      expect(Number.isInteger(weight) && weight >= 1).toBe(true);
    }
  }
});

test("maps that leagues already use are still there", () => {
  for (const id of ["world", "europe", "netherlands"]) expect(MAPS[id]).toBeDefined();
});

test("random points stay within the radius", () => {
  const [lat, lng] = MAPS.netherlands.places[0];
  for (let i = 0; i < 200; i++) {
    expect(distanceKm({ lat, lng }, pointNear([lat, lng], 3))).toBeLessThan(3.05);
  }
});

test("smaller maps score the same error more strictly", () => {
  expect(scoreFor(50, MAPS.netherlands.scaleKm)).toBeLessThan(scoreFor(50, MAPS.europe.scaleKm));
  expect(scoreFor(50, MAPS.europe.scaleKm)).toBeLessThan(scoreFor(50, MAPS.world.scaleKm));
});

test("spots start near a place of the map, and bigger towns come up more often", () => {
  const db = openDatabase(":memory:");
  const leagues = createLeagues(db, { now: () => 0 });
  const players = createPlayers(db, ["anna@example.com"]);
  const anna = players.fromSession(players.signIn({ sub: "1", email: "anna@example.com", email_verified: true, name: "Anna" }).token);
  const { places, spreadKm } = MAPS.netherlands;
  const weights = new Map(places.map(([lat, lng, weight]) => [`${lat},${lng}`, weight]));
  const heavy = places.map(([, , w]) => w).sort((a, b) => a - b)[Math.floor(places.length / 2)];

  let big = 0;
  let total = 0;
  for (let i = 0; i < 20; i++) {
    const { id } = leagues.create(anna, { name: `L${i}`, map: "netherlands", rounds: 10, spotsPerRound: 10 });
    leagues.start(anna, id, { from: "now" });
    const spots = db
      .query("SELECT place, candidates FROM spot WHERE round_id IN (SELECT id FROM round WHERE league_id = ?)")
      .all(id);
    for (const { place, candidates } of spots) {
      const [lat, lng] = place.split(",").map(Number);
      expect(weights.has(place)).toBe(true);
      expect(distanceKm({ lat, lng }, JSON.parse(candidates)[0])).toBeLessThan(spreadKm + 0.05);
      big += weights.get(place) > heavy ? 1 : 0;
      total += 1;
    }
    leagues.remove({ ...anna, admin: true }, id);
  }
  // Half the places weigh more than the median; with weighting they are clearly more than half the spots.
  expect(big / total).toBeGreaterThan(0.6);
});
