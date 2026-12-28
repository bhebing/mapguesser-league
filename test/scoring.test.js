import { expect, test } from "bun:test";
import { distanceKm, scoreFor } from "../public/scoring.js";

test("distance between Amsterdam and Paris is about 430 km", () => {
  const km = distanceKm({ lat: 52.3676, lng: 4.9041 }, { lat: 48.8566, lng: 2.3522 });
  expect(km).toBeGreaterThan(420);
  expect(km).toBeLessThan(440);
});

test("a perfect guess scores 5000 and the score drops with distance", () => {
  expect(scoreFor(0)).toBe(5000);
  expect(scoreFor(100)).toBeGreaterThan(scoreFor(1000));
  expect(scoreFor(20000)).toBe(0);
});
