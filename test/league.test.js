import { beforeEach, expect, test } from "bun:test";
import { distanceKm } from "../public/scoring.js";
import { dayWindow, openLeague } from "../src/league.js";

const HOUR = 3_600_000;
const NOON = Date.parse("2026-12-28T12:00:00+01:00");
let clock, league;

beforeEach(() => {
  clock = NOON;
  league = openLeague(":memory:", () => clock);
});

function start(gameId) {
  const { number, candidates } = league.currentRound(gameId);
  league.startRound(gameId, { number, candidate: 0 });
  return { number, spot: candidates[0] };
}

test("a day runs from midnight to midnight in Dutch time", () => {
  expect(dayWindow(NOON)).toEqual({
    opensAt: Date.parse("2026-12-28T00:00:00+01:00"),
    closesAt: Date.parse("2026-12-29T00:00:00+01:00"),
  });
  // Year end and both clock changes.
  expect(dayWindow(Date.parse("2026-12-31T23:59:00+01:00")).closesAt).toBe(Date.parse("2027-01-01T00:00:00+01:00"));
  const spring = dayWindow(Date.parse("2027-03-28T12:00:00+02:00"));
  expect(spring.closesAt - spring.opensAt).toBe(23 * HOUR);
  const autumn = dayWindow(Date.parse("2027-10-31T12:00:00+01:00"));
  expect(autumn.closesAt - autumn.opensAt).toBe(25 * HOUR);
});

test("everyone gets the same spots, and new ones the next day", () => {
  const spots = () => league.currentRound(league.createGame().id).candidates;
  const first = spots();
  expect(first).toHaveLength(6);
  expect(spots()).toEqual(first);
  clock += 24 * HOUR;
  expect(spots()).not.toEqual(first);
});

test("a full game of five perfect guesses scores 25,000", () => {
  const { id } = league.createGame();
  let result;
  for (let i = 1; i <= 5; i++) {
    const { number, spot } = start(id);
    expect(number).toBe(i);
    clock += 20_000;
    result = league.submitGuess(id, { number, pin: spot, distance: 0 });
    expect(result.seconds).toBe(20);
  }
  expect(result).toMatchObject({ total: 25_000, finished: true });
  expect(() => league.currentRound(id)).toThrow("finished");
});

test("no pin and late guesses score nothing", () => {
  const { id } = league.createGame();
  let { number } = start(id);
  clock += 60_000;
  expect(league.submitGuess(id, { number, pin: null, distance: null }).score).toBe(0);

  const second = start(id);
  clock += 66_000;
  const late = league.submitGuess(id, { number: second.number, pin: second.spot, distance: 0 });
  expect(late).toMatchObject({ score: 0, late: true, seconds: 60 });
});

test("restarting a round does not reset the clock", () => {
  const { id } = league.createGame();
  start(id);
  clock += 50_000;
  expect(league.startRound(id, { number: 1, candidate: 0 }).startedAt).toBe(NOON);
});

test("invalid requests are refused", () => {
  const { id } = league.createGame();
  expect(() => league.currentRound("nope")).toThrow("Unknown game");
  expect(() => league.submitGuess(id, { number: 1, pin: null })).toThrow("not started");
  expect(() => league.startRound(id, { number: 2, candidate: 0 })).toThrow("current round");
  expect(() => league.startRound(id, { number: 1, candidate: 9 })).toThrow("start point");
  expect(() => league.startRound(id, { number: 1, candidate: "length" })).toThrow("start point");

  const { spot } = start(id);
  const pin = { lat: 0, lng: 0 };
  expect(() => league.submitGuess(id, { number: 1, pin, distance: 0 })).toThrow("does not match");
  expect(() => league.submitGuess(id, { number: 1, pin: { lat: "a", lng: 0 }, distance: 0 })).toThrow("Invalid");
});

test("a repeated guess returns the first result and changes nothing", () => {
  const { id } = league.createGame();
  const { number, spot } = start(id);
  clock += 10_000;
  const pin = { lat: 0, lng: 0 };
  const first = league.submitGuess(id, { number, pin, distance: distanceKm(spot, pin) });
  clock += 10_000;
  expect(league.submitGuess(id, { number, pin: spot, distance: 0 })).toEqual(first);
});

test("places are not repeated within a week", () => {
  const seen = new Set();
  for (let day = 0; day < 7; day++) {
    const { id } = league.createGame();
    for (let i = 0; i < 5; i++) {
      const { number, spot } = start(id);
      for (const other of seen) expect(distanceKm(JSON.parse(other), spot)).toBeGreaterThan(6);
      seen.add(JSON.stringify(spot));
      league.submitGuess(id, { number, pin: null });
    }
    clock += 24 * HOUR;
  }
});
