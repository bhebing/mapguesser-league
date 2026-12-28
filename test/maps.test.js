import { expect, test } from "bun:test";
import { MAPS, pointNear } from "../public/maps.js";
import { distanceKm, scoreFor } from "../public/scoring.js";

test("every map has enough unique, valid places", () => {
  for (const { places } of Object.values(MAPS)) {
    expect(places.length).toBeGreaterThanOrEqual(25);
    expect(new Set(places.map(String)).size).toBe(places.length);
    for (const [lat, lng] of places) {
      expect(Math.abs(lat)).toBeLessThan(90);
      expect(Math.abs(lng)).toBeLessThan(180);
    }
  }
});

test("random points stay within the radius", () => {
  const [lat, lng] = MAPS.netherlands.places[0];
  for (let i = 0; i < 200; i++) {
    expect(distanceKm({ lat, lng }, pointNear([lat, lng], 3))).toBeLessThan(3.05);
  }
});

test("smaller maps score the same error more strictly", () => {
  expect(scoreFor(50, MAPS.netherlands.scaleKm)).toBeLessThan(scoreFor(50, MAPS.world.scaleKm));
});
