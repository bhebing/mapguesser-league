import { beforeEach, expect, test } from "bun:test";
import { distanceKm } from "../public/scoring.js";
import { openDatabase } from "../src/db.js";
import { createLeague, dayWindow } from "../src/league.js";
import { createPlayers } from "../src/players.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOON = Date.parse("2026-12-28T12:00:00+01:00");
const MIDNIGHT = Date.parse("2026-12-29T00:00:00+01:00");
const FAR = { lat: 0, lng: 0 };
let clock, league, anna, ben;

beforeEach(() => {
  clock = NOON;
  const db = openDatabase(":memory:");
  league = createLeague(db, () => clock);
  const emails = ["anna@example.com", "ben@example.com"];
  const players = createPlayers(db, emails, () => clock);
  [anna, ben] = emails.map((email, i) => {
    const claims = { sub: String(i), email, email_verified: true, name: email.split("@")[0] };
    return players.fromSession(players.signIn(claims).token).id;
  });
});

function start(player, id) {
  const { number, candidates } = league.currentRound(player, id);
  league.startRound(player, id, { number, candidate: 0 });
  return { number, spot: candidates[0] };
}

/** Plays rounds with perfect guesses, except for the first `misses`. */
function play(player, { seconds = 10, misses = 0, rounds = 5 } = {}) {
  const { id } = league.openGame(player);
  let result;
  for (let i = 0; i < rounds; i++) {
    const { number, spot } = start(player, id);
    clock += seconds * 1000;
    const guess = i < misses ? { pin: null } : { pin: spot, distance: 0 };
    result = league.submitGuess(player, id, { number, ...guess });
  }
  return result;
}

test("a day runs from midnight to midnight in Dutch time", () => {
  expect(dayWindow(NOON)).toEqual({ opensAt: Date.parse("2026-12-28T00:00:00+01:00"), closesAt: MIDNIGHT });
  // Year end and both clock changes.
  expect(dayWindow(Date.parse("2026-12-31T23:59:00+01:00")).closesAt).toBe(Date.parse("2027-01-01T00:00:00+01:00"));
  const spring = dayWindow(Date.parse("2027-03-28T12:00:00+02:00"));
  expect(spring.closesAt - spring.opensAt).toBe(23 * HOUR);
  const autumn = dayWindow(Date.parse("2027-10-31T12:00:00+01:00"));
  expect(autumn.closesAt - autumn.opensAt).toBe(25 * HOUR);
});

test("everyone gets the same spots, and new ones the next day", () => {
  const spots = (player) => league.currentRound(player, league.openGame(player).id).candidates;
  const first = spots(anna);
  expect(first).toHaveLength(6);
  expect(spots(ben)).toEqual(first);
  clock += DAY;
  expect(spots(anna)).not.toEqual(first);
});

test("a full game of perfect guesses scores 25,000, and there is one attempt", () => {
  expect(play(anna, { seconds: 20 })).toMatchObject({ total: 25_000, seconds: 20, finished: true });
  const { id } = league.openGame(anna);
  expect(() => league.currentRound(anna, id)).toThrow("finished");
  expect(league.home(anna)).toMatchObject({ status: "finished" });
  expect(league.home(anna).results).toHaveLength(5);
});

test("a game can be resumed, but the clock keeps running", () => {
  const { id } = league.openGame(anna);
  start(anna, id);
  clock += 50_000;
  expect(league.openGame(anna).id).toBe(id);
  expect(league.currentRound(anna, id).number).toBe(1);
  expect(league.startRound(anna, id, { number: 1, candidate: 0 }).remainingMs).toBe(10_000);
  clock += HOUR;
  expect(league.startRound(anna, id, { number: 1, candidate: 0 }).remainingMs).toBe(0);
});

test("after a reload, the spot the player sees now is the one that counts", () => {
  const { id } = league.openGame(anna);
  start(anna, id);
  const { candidates } = league.currentRound(anna, id);
  league.startRound(anna, id, { number: 1, candidate: 1 });
  const guess = { number: 1, pin: candidates[1], distance: 0 };
  expect(league.submitGuess(anna, id, guess).score).toBe(5000);
});

test("no pin and late guesses score nothing", () => {
  const { id } = league.openGame(anna);
  const { number } = start(anna, id);
  clock += 60_000;
  expect(league.submitGuess(anna, id, { number, pin: null, distance: null }).score).toBe(0);
  const second = start(anna, id);
  clock += 66_000;
  const late = league.submitGuess(anna, id, { number: second.number, pin: second.spot, distance: 0 });
  expect(late).toMatchObject({ score: 0, late: true, seconds: 60 });
});

test("midnight ends the day, also in the middle of a round", () => {
  clock = MIDNIGHT - 20_000;
  const { id } = league.openGame(anna);
  const { number, candidates } = league.currentRound(anna, id);
  expect(league.startRound(anna, id, { number, candidate: 0 }).remainingMs).toBe(20_000);
  clock = MIDNIGHT + 1000;
  const guess = { number, pin: candidates[0], distance: 0 };
  expect(league.submitGuess(anna, id, guess)).toMatchObject({ score: 5000, seconds: 20 });
  expect(() => league.currentRound(anna, id)).toThrow("closed");
  expect(league.home(anna).lastDay.ranking[0]).toMatchObject({ total: 5000, finished: false, winner: true });
});

test("a guess long after midnight is refused", () => {
  clock = MIDNIGHT - 20_000;
  const { id } = league.openGame(anna);
  const { number, spot } = start(anna, id);
  clock = MIDNIGHT + 6000;
  expect(() => league.submitGuess(anna, id, { number, pin: spot, distance: 0 })).toThrow("closed");
});

test("scores of others stay hidden until you have finished", () => {
  play(ben);
  play(anna, { rounds: 4 });
  const before = league.home(anna);
  expect(before.today.map(({ name, status }) => [name, status])).toEqual([
    ["anna", "playing"],
    ["ben", "finished"],
  ]);
  expect(JSON.stringify(before.today)).not.toMatch(/total|seconds|25000/);
  expect(before.standings).toEqual([]);

  const { id } = league.openGame(anna);
  const { number } = start(anna, id);
  league.submitGuess(anna, id, { number, pin: null });
  expect(league.home(anna).today[0]).toMatchObject({ name: "ben", total: 25_000 });
});

test("the highest total wins the day, and the fastest player wins a tie", () => {
  play(anna, { seconds: 5, misses: 1 });
  play(ben, { seconds: 30 });
  clock += DAY;
  play(anna, { seconds: 10 });
  play(ben, { seconds: 11 });
  clock += DAY;
  play(ben);
  clock += DAY;

  const { lastDay, standings } = league.home(anna);
  expect(lastDay.ranking.map(({ name, winner }) => [name, winner])).toEqual([["ben", true]]);
  expect(standings).toEqual([
    { playerId: ben, name: "ben", days: 3, wins: 2, points: 75_000 },
    { playerId: anna, name: "anna", days: 2, wins: 1, points: 45_000 },
  ]);
});

test("stopping early does not win a tie, and zero points never wins", () => {
  // Same total; Anna skipped the last spot, Ben played it without a pin.
  play(anna, { seconds: 10, rounds: 4 });
  const { id } = league.openGame(ben);
  for (let i = 0; i < 5; i++) {
    const { number, spot } = start(ben, id);
    clock += 10_000;
    league.submitGuess(ben, id, i < 4 ? { number, pin: spot, distance: 0 } : { number, pin: null });
  }
  clock += DAY;
  expect(league.home(anna).lastDay.ranking.map(({ name, winner }) => [name, winner])).toEqual([
    ["ben", true],
    ["anna", false],
  ]);
  play(anna, { misses: 5 });
  clock += DAY;
  expect(league.home(anna).lastDay.ranking[0].winner).toBe(false);
});

test("invalid requests are refused", () => {
  const { id } = league.openGame(anna);
  expect(() => league.currentRound(anna, "nope")).toThrow("Unknown game");
  expect(() => league.currentRound(ben, id)).toThrow("Unknown game");
  expect(() => league.submitGuess(anna, id, { number: 1, pin: null })).toThrow("not started");
  expect(() => league.startRound(anna, id, { number: 2, candidate: 0 })).toThrow("current round");
  for (const candidate of [9, -1, "length", null]) {
    expect(() => league.startRound(anna, id, { number: 1, candidate })).toThrow("start point");
  }
  start(anna, id);
  expect(() => league.submitGuess(anna, id, { number: 1, pin: FAR, distance: 0 })).toThrow("does not match");
  expect(() => league.submitGuess(anna, id, { number: 1, pin: { lat: "a", lng: 0 }, distance: 0 })).toThrow("Invalid");
  expect(() => league.submitGuess(anna, id, { number: 1, distance: 0 })).toThrow("Invalid");
});

test("a repeated guess returns the first result and changes nothing", () => {
  const { id } = league.openGame(anna);
  const { number, spot } = start(anna, id);
  clock += 10_000;
  const first = league.submitGuess(anna, id, { number, pin: FAR, distance: distanceKm(spot, FAR) });
  clock += 10_000;
  expect(league.submitGuess(anna, id, { number, pin: spot, distance: 0 })).toEqual(first);
});

test("places are not repeated within a week", () => {
  const seen = [];
  for (let day = 0; day < 7; day++) {
    const { id } = league.openGame(anna);
    for (let i = 0; i < 5; i++) {
      const { number, spot } = start(anna, id);
      for (const other of seen) expect(distanceKm(other, spot)).toBeGreaterThan(6);
      seen.push(spot);
      league.submitGuess(anna, id, { number, pin: null });
    }
    clock += DAY;
  }
});

test("restarting today gives everyone new spots and a new attempt, and keeps earlier days", () => {
  play(anna, { seconds: 30 });
  clock += DAY;
  play(anna);
  const { id } = league.openGame(ben);
  const before = league.currentRound(ben, id).candidates;
  start(ben, id);

  expect(league.restartToday()).toEqual({ games: 2 });
  expect(league.home(anna)).toMatchObject({ status: "new", results: [] });
  expect(() => league.currentRound(ben, id)).toThrow("Unknown game");
  const again = league.openGame(ben).id;
  expect(again).not.toBe(id);
  expect(league.currentRound(ben, again).candidates).not.toEqual(before);
  expect(league.home(anna).lastDay.ranking).toHaveLength(1);
  expect(league.home(anna).standings[0]).toMatchObject({ name: "anna", wins: 1, days: 1 });

  expect(play(anna, { seconds: 20 })).toMatchObject({ total: 25_000, finished: true });
  expect(league.restartToday()).toEqual({ games: 2 });
  expect(league.restartToday()).toEqual({ games: 0 });
});
