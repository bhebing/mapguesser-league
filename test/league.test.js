import { beforeEach, expect, test } from "bun:test";
import { distanceKm } from "../public/scoring.js";
import { openDatabase } from "../src/db.js";
import { createLeagues, dayWindow, roundWindows } from "../src/league.js";
import { createPlayers } from "../src/players.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOON = Date.parse("2026-12-28T12:00:00+01:00");
const MIDNIGHT = Date.parse("2026-12-29T00:00:00+01:00");
const FAR = { lat: 0, lng: 0 };
const MIDNIGHT_START = { from: "midnight" };
let clock, leagues, anna, ben, cas, admin;

beforeEach(() => {
  clock = NOON;
  const db = openDatabase(":memory:");
  leagues = createLeagues(db, { now: () => clock });
  const emails = ["anna", "ben", "cas", "root"].map((name) => `${name}@example.com`);
  const players = createPlayers(db, emails, () => clock);
  [anna, ben, cas, admin] = ["anna", "ben", "cas", "root"].map((name, i) => {
    const claims = { sub: String(i), email: `${name}@example.com`, email_verified: true, name };
    const { id } = players.fromSession(players.signIn(claims).token);
    return { id, admin: name === "root" };
  });
});

/** Anna's league with Ben in it, started at noon; round 1 opens at midnight. */
function league(settings = {}) {
  const { id, joinCode } = leagues.create(anna, { name: "Friends", ...settings });
  leagues.join(ben, joinCode);
  leagues.start(anna, id, MIDNIGHT_START);
  clock = MIDNIGHT + HOUR;
  return id;
}

function start(player, gameId) {
  const { number, candidates } = leagues.currentSpot(player.id, gameId);
  leagues.startSpot(player.id, gameId, { number, candidate: 0 });
  return { number, spot: candidates[0] };
}

/** Plays spots with perfect guesses, except for the first `misses`. */
function play(player, leagueId, { seconds = 10, misses = 0, spots = 5 } = {}) {
  const { id } = leagues.openGame(player, leagueId);
  let result;
  for (let i = 0; i < spots; i++) {
    const { number, spot } = start(player, id);
    clock += seconds * 1000;
    const guess = i < misses ? { pin: null } : { pin: spot, distance: 0 };
    result = leagues.submitGuess(player.id, id, { number, ...guess });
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

test("rounds follow each other from the next midnight", () => {
  expect(roundWindows(NOON, 3, 2)).toEqual([
    { number: 1, opensAt: MIDNIGHT, closesAt: MIDNIGHT + 2 * DAY },
    { number: 2, opensAt: MIDNIGHT + 2 * DAY, closesAt: MIDNIGHT + 4 * DAY },
    { number: 3, opensAt: MIDNIGHT + 4 * DAY, closesAt: MIDNIGHT + 6 * DAY },
  ]);
  // Across the spring clock change, a round still ends at midnight.
  const [, spring] = roundWindows(Date.parse("2027-03-27T09:00:00+01:00"), 2, 1);
  expect(spring).toEqual({
    number: 2,
    opensAt: Date.parse("2027-03-29T00:00:00+02:00"),
    closesAt: Date.parse("2027-03-30T00:00:00+02:00"),
  });
  // Started now: exactly 24 hours a day, whatever the clock says.
  expect(roundWindows(NOON, 2, 2, "now")).toEqual([
    { number: 1, opensAt: NOON, closesAt: NOON + 2 * DAY },
    { number: 2, opensAt: NOON + 2 * DAY, closesAt: NOON + 4 * DAY },
  ]);
});

test("settings are checked, with defaults for what is left out", () => {
  const view = leagues.create(anna, { name: "  Weekend   league " });
  expect(view).toMatchObject({
    name: "Weekend league",
    map: "world",
    mapName: "World",
    rounds: 5,
    roundDays: 1,
    spotsPerRound: 5,
    secondsPerSpot: 120,
    moving: true,
    panning: true,
    zooming: true,
    status: "draft",
    canManage: true,
    owner: { id: anna.id, name: "anna" },
    members: [{ playerId: anna.id, name: "anna" }],
  });
  expect(view.joinCode).toMatch(/^[A-Z2-9]{8}$/);

  const bad = [
    [{ name: "" }, "name"],
    [{ name: "x".repeat(41) }, "name"],
    [{ map: "mars" }, "map"],
    [{ map: "toString" }, "map"],
    [{ rounds: 0 }, "Rounds"],
    [{ rounds: 11 }, "Rounds"],
    [{ rounds: 2.5 }, "Rounds"],
    [{ roundDays: 4 }, "Round length"],
    [{ spotsPerRound: "5" }, "Spots"],
    [{ secondsPerSpot: 5 }, "Time"],
    [{ secondsPerSpot: 301 }, "Time"],
    [{ moving: "yes" }, "Moving"],
  ];
  for (const [settings, message] of bad) {
    expect(() => leagues.update(anna, view.id, settings)).toThrow(message);
  }
  expect(() => leagues.update(anna, view.id, null)).toThrow("Invalid settings");

  // Without panning, moving is off too.
  expect(leagues.update(anna, view.id, { panning: false, moving: true, secondsPerSpot: null })).toMatchObject({
    panning: false,
    moving: false,
    secondsPerSpot: null,
    name: "Weekend league",
  });
});

test("a player can own one league that has not finished (admins any number), and join any number", () => {
  const first = leagues.create(anna, { name: "First" });
  expect(leagues.list(anna.id).canCreate).toBe(false);
  expect(() => leagues.create(anna, { name: "Second" })).toThrow("already run a league");

  // Site admins may run any number of leagues.
  leagues.create(admin, { name: "Admin one" });
  leagues.create(admin, { name: "Admin two" });
  expect(leagues.list(admin.id, true).canCreate).toBe(true);

  leagues.remove(anna, first.id);
  const { id, joinCode } = leagues.create(anna, { name: "Second", rounds: 1 });
  const other = leagues.create(ben, { name: "Ben's" });
  leagues.join(anna, other.joinCode);
  leagues.join(ben, joinCode);
  leagues.start(anna, id, MIDNIGHT_START);
  clock = MIDNIGHT + DAY;
  expect(leagues.list(anna.id)).toMatchObject({
    canCreate: true,
    leagues: [
      { name: "Ben's", status: "draft", owner: false },
      { name: "Second", status: "finished", owner: true },
    ],
  });
});

test("a league goes from draft to waiting, running and finished", () => {
  const { id, joinCode } = leagues.create(anna, { name: "Friends", rounds: 2, roundDays: 2, spotsPerRound: 3 });
  leagues.join(ben, joinCode);
  expect(() => leagues.openGame(anna, id)).toThrow("No round is open");

  expect(leagues.start(anna, id, MIDNIGHT_START)).toMatchObject({
    status: "waiting",
    roundCount: 2,
    firstOpensAt: MIDNIGHT,
    lastClosesAt: MIDNIGHT + 4 * DAY,
    openRound: null,
  });
  expect(() => leagues.update(anna, id, { rounds: 3 })).toThrow("cannot change");
  expect(() => leagues.start(anna, id, MIDNIGHT_START)).toThrow("already started");
  expect(() => leagues.openGame(anna, id)).toThrow("No round is open");

  clock = MIDNIGHT + HOUR;
  expect(leagues.view(ben, id)).toMatchObject({ status: "running", openRound: { number: 1, status: "new" } });
  expect(play(anna, id, { spots: 3 })).toMatchObject({ total: 15_000, finished: true });
  clock = MIDNIGHT + 2 * DAY + HOUR;
  expect(leagues.view(ben, id).openRound.number).toBe(2);
  play(ben, id, { spots: 3, misses: 1 });

  clock = MIDNIGHT + 4 * DAY;
  const done = leagues.view(ben, id);
  expect(done).toMatchObject({ status: "finished", openRound: null, winner: { name: "anna", points: 15_000 } });
  expect(done.history.map((round) => round.number)).toEqual([2, 1]);
  expect(() => leagues.openGame(anna, id)).toThrow("No round is open");
});

test("an owner can start now, and rounds then last exactly their length", () => {
  const { id, joinCode } = leagues.create(anna, { name: "Now", rounds: 2 });
  leagues.join(ben, joinCode);
  expect(() => leagues.start(anna, id, {})).toThrow("Start now or at midnight");
  expect(() => leagues.start(anna, id, { from: "tomorrow" })).toThrow("Start now or at midnight");
  expect(() => leagues.start(ben, id, { from: "now" })).toThrow("Only the owner");
  expect(leagues.start(anna, id, { from: "now" })).toMatchObject({
    status: "running",
    firstOpensAt: NOON,
    lastClosesAt: NOON + 2 * DAY,
    openRound: { number: 1, status: "new", closesAt: NOON + DAY },
  });
  expect(play(ben, id)).toMatchObject({ total: 25_000, finished: true });
  clock = NOON + DAY;
  expect(leagues.view(anna, id)).toMatchObject({ status: "running", openRound: { number: 2 } });
  expect(leagues.view(anna, id).standings[0]).toMatchObject({ name: "ben", points: 25_000 });
  clock = NOON + 2 * DAY;
  expect(leagues.view(anna, id).status).toBe("finished");
});

test("only invited players with the link join, until the last round opens", () => {
  const { id, joinCode } = leagues.create(anna, { name: "Friends", rounds: 2 });
  expect(leagues.invitation(cas, joinCode)).toMatchObject({
    id,
    name: "Friends",
    owner: "anna",
    status: "draft",
    member: false,
    open: true,
  });
  expect(() => leagues.view(cas, id)).toThrow("Unknown league");
  expect(leagues.join(cas, joinCode)).toEqual({ id });
  expect(leagues.join(cas, joinCode)).toEqual({ id });
  expect(leagues.view(cas, id).members.map((m) => m.name)).toEqual(["anna", "cas"]);

  const fresh = leagues.newJoinCode(anna, id).joinCode;
  expect(() => leagues.invitation(ben, joinCode)).toThrow("does not work");
  expect(() => leagues.invitation(ben, undefined)).toThrow("does not work");
  leagues.start(anna, id, MIDNIGHT_START);
  clock = MIDNIGHT + HOUR;
  expect(leagues.join(ben, fresh)).toEqual({ id });
  clock = MIDNIGHT + DAY + HOUR;
  expect(leagues.invitation(admin, fresh).open).toBe(false);
  expect(() => leagues.join(admin, fresh)).toThrow("can no longer be joined");
});

test("members see a league, the owner and site admins manage it", () => {
  const { id, joinCode } = leagues.create(anna, { name: "Friends" });
  leagues.join(ben, joinCode);
  expect(leagues.view(ben, id)).toMatchObject({ canManage: false, joinCode: null, member: true });
  for (const action of [
    () => leagues.update(ben, id, { rounds: 2 }),
    () => leagues.start(ben, id, MIDNIGHT_START),
    () => leagues.remove(ben, id),
    () => leagues.newJoinCode(ben, id),
    () => leagues.removeMember(ben, id, anna.id),
    () => leagues.restartRound(ben, id),
  ]) {
    expect(action).toThrow("Only the owner");
  }
  for (const action of [() => leagues.view(cas, id), () => leagues.start(cas, id, MIDNIGHT_START), () => leagues.openGame(cas, id)]) {
    expect(action).toThrow("Unknown league");
  }
  expect(() => leagues.view(anna, null)).toThrow("Unknown league");

  expect(leagues.view(admin, id)).toMatchObject({ canManage: true, member: false, joinCode });
  expect(leagues.update(admin, id, { rounds: 2 }).rounds).toBe(2);
  expect(leagues.all()).toEqual([{ id, name: "Friends", owner: "anna", members: 2, status: "draft" }]);
});

test("a started league can only be deleted by a site admin, with everything in it", () => {
  const id = league();
  play(anna, id);
  expect(() => leagues.remove(anna, id)).toThrow("cannot be deleted");
  leagues.remove(admin, id);
  expect(leagues.all()).toEqual([]);
  expect(leagues.list(anna.id)).toEqual({ leagues: [], canCreate: true });
});

test("a removed member keeps their results, and the owner cannot be removed", () => {
  const id = league({ rounds: 2 });
  play(ben, id);
  expect(() => leagues.removeMember(anna, id, anna.id)).toThrow("owner cannot be removed");
  expect(leagues.removeMember(anna, id, ben.id).members.map((m) => m.name)).toEqual(["anna"]);
  expect(() => leagues.removeMember(anna, id, ben.id)).toThrow("Not a member");
  expect(() => leagues.view(ben, id)).toThrow("Unknown league");
  clock += DAY;
  expect(leagues.view(anna, id).standings.map((row) => [row.name, row.points])).toEqual([
    ["ben", 25_000],
    ["anna", 0],
  ]);
});

test("a full game of perfect guesses scores 5,000 a spot, and there is one attempt", () => {
  const id = league({ spotsPerRound: 3 });
  expect(play(anna, id, { seconds: 20, spots: 3 })).toMatchObject({ total: 15_000, seconds: 20, finished: true });
  const again = leagues.openGame(anna, id);
  expect(() => leagues.currentSpot(anna.id, again.id)).toThrow("finished");
  const { openRound } = leagues.view(anna, id);
  expect(openRound).toMatchObject({ status: "finished" });
  expect(openRound.results).toHaveLength(3);
  expect(leagues.list(anna.id).leagues[0]).toMatchObject({ played: true, openRound: { number: 1 } });
});

test("everyone gets the same spots, and new ones the next round", () => {
  const id = league();
  const spots = (player) => leagues.currentSpot(player.id, leagues.openGame(player, id).id).candidates;
  const first = spots(anna);
  expect(first).toHaveLength(6);
  expect(spots(ben)).toEqual(first);
  clock += DAY;
  expect(spots(anna)).not.toEqual(first);
});

test("spots are not repeated within a league", () => {
  const id = league({ rounds: 5 });
  const seen = [];
  for (let round = 0; round < 5; round++) {
    const { id: gameId } = leagues.openGame(anna, id);
    for (let i = 0; i < 5; i++) {
      const { number, spot } = start(anna, gameId);
      for (const other of seen) expect(distanceKm(other, spot)).toBeGreaterThan(6);
      seen.push(spot);
      leagues.submitGuess(anna.id, gameId, { number, pin: null });
    }
    clock += DAY;
  }
});

test("a game can be resumed, but the clock keeps running", () => {
  const id = league();
  const { id: gameId } = leagues.openGame(anna, id);
  start(anna, gameId);
  clock += 110_000;
  expect(leagues.openGame(anna, id).id).toBe(gameId);
  expect(leagues.currentSpot(anna.id, gameId).number).toBe(1);
  expect(leagues.startSpot(anna.id, gameId, { number: 1, candidate: 0 }).remainingMs).toBe(10_000);
  clock += HOUR;
  expect(leagues.startSpot(anna.id, gameId, { number: 1, candidate: 0 }).remainingMs).toBe(0);
});

test("without a time limit, the clock runs until the round closes", () => {
  const id = league({ secondsPerSpot: null });
  const { id: gameId } = leagues.openGame(anna, id);
  expect(leagues.startSpot(anna.id, gameId, { number: 1, candidate: 0 }).remainingMs).toBeNull();
  const { candidates } = leagues.currentSpot(anna.id, gameId);
  clock += 10 * HOUR;
  expect(leagues.submitGuess(anna.id, gameId, { number: 1, pin: candidates[0], distance: 0 }).score).toBe(5000);
});

test("after a reload, the spot the player sees now is the one that counts", () => {
  const id = league();
  const { id: gameId } = leagues.openGame(anna, id);
  start(anna, gameId);
  const { candidates } = leagues.currentSpot(anna.id, gameId);
  leagues.startSpot(anna.id, gameId, { number: 1, candidate: 1 });
  const guess = { number: 1, pin: candidates[1], distance: 0 };
  expect(leagues.submitGuess(anna.id, gameId, guess).score).toBe(5000);
});

test("no pin and late guesses score nothing", () => {
  const id = league();
  const { id: gameId } = leagues.openGame(anna, id);
  const { number } = start(anna, gameId);
  clock += 120_000;
  expect(leagues.submitGuess(anna.id, gameId, { number, pin: null, distance: null }).score).toBe(0);
  const second = start(anna, gameId);
  clock += 126_000;
  const late = leagues.submitGuess(anna.id, gameId, { number: second.number, pin: second.spot, distance: 0 });
  expect(late).toMatchObject({ score: 0, late: true, seconds: 120 });
});

test("the end of a round also ends a spot that is being played", () => {
  const id = league({ rounds: 2 });
  const closes = MIDNIGHT + DAY;
  clock = closes - 20_000;
  const { id: gameId } = leagues.openGame(anna, id);
  const { number, candidates } = leagues.currentSpot(anna.id, gameId);
  expect(leagues.startSpot(anna.id, gameId, { number, candidate: 0 }).remainingMs).toBe(20_000);
  clock = closes + 1000;
  const guess = { number, pin: candidates[0], distance: 0 };
  expect(leagues.submitGuess(anna.id, gameId, guess)).toMatchObject({ score: 5000, seconds: 20 });
  expect(() => leagues.currentSpot(anna.id, gameId)).toThrow("closed");
  expect(leagues.view(anna, id).history[0].ranking[0]).toMatchObject({ total: 5000, finished: false, winner: true });
});

test("a guess long after the round closed is refused", () => {
  const id = league({ rounds: 2 });
  clock = MIDNIGHT + DAY - 20_000;
  const { id: gameId } = leagues.openGame(anna, id);
  const { number, spot } = start(anna, gameId);
  clock = MIDNIGHT + DAY + 6000;
  expect(() => leagues.submitGuess(anna.id, gameId, { number, pin: spot, distance: 0 })).toThrow("closed");
});

test("scores of others stay hidden until you have finished", () => {
  const id = league();
  leagues.join(cas, leagues.view(anna, id).joinCode);
  play(ben, id);
  play(anna, id, { spots: 4 });
  const before = leagues.view(anna, id).openRound;
  expect(before.players.map(({ name, status }) => [name, status])).toEqual([
    ["anna", "playing"],
    ["ben", "finished"],
    ["cas", "waiting"],
  ]);
  expect(JSON.stringify(before.players)).not.toMatch(/total|seconds|25000/);
  expect(leagues.view(anna, id).standings.every((row) => row.points === 0)).toBe(true);

  const { id: gameId } = leagues.openGame(anna, id);
  const { number } = start(anna, gameId);
  leagues.submitGuess(anna.id, gameId, { number, pin: null });
  expect(leagues.view(anna, id).openRound.players[0]).toMatchObject({ name: "ben", total: 25_000 });
  expect(leagues.view(cas, id).openRound).toMatchObject({ status: "new", results: [] });
});

test("standings go by total points, with round wins breaking ties", () => {
  const id = league({ rounds: 4 });
  leagues.join(cas, leagues.view(anna, id).joinCode);
  play(anna, id, { seconds: 5, misses: 1 });
  play(ben, id, { seconds: 30 });
  clock += DAY;
  play(anna, id, { seconds: 10 });
  play(ben, id, { seconds: 11, misses: 1 });
  clock += DAY;
  play(ben, id, { misses: 5 });
  play(anna, id, { misses: 5 });
  clock += DAY;
  play(anna, id, { misses: 4 });
  clock += DAY;

  const { history, standings, winner, status } = leagues.view(anna, id);
  expect(status).toBe("finished");
  expect(history[1].ranking.every((entry) => !entry.winner)).toBe(true);
  expect(standings).toEqual([
    { playerId: anna.id, name: "anna", played: 4, wins: 2, points: 50_000 },
    { playerId: ben.id, name: "ben", played: 3, wins: 1, points: 45_000 },
    { playerId: cas.id, name: "cas", played: 0, wins: 0, points: 0 },
  ]);
  expect(winner).toMatchObject({ name: "anna" });
});

test("stopping early does not win a tie", () => {
  const id = league({ rounds: 2 });
  // Same total; Anna skipped the last spot, Ben played it without a pin.
  play(anna, id, { seconds: 10, spots: 4 });
  const { id: gameId } = leagues.openGame(ben, id);
  for (let i = 0; i < 5; i++) {
    const { number, spot } = start(ben, gameId);
    clock += 10_000;
    leagues.submitGuess(ben.id, gameId, i < 4 ? { number, pin: spot, distance: 0 } : { number, pin: null });
  }
  clock += DAY;
  expect(leagues.view(anna, id).history[0].ranking.map(({ name, winner }) => [name, winner])).toEqual([
    ["ben", true],
    ["anna", false],
  ]);
});

test("invalid requests are refused", () => {
  const id = league();
  const { id: gameId } = leagues.openGame(anna, id);
  expect(() => leagues.currentSpot(anna.id, "nope")).toThrow("Unknown game");
  expect(() => leagues.currentSpot(ben.id, gameId)).toThrow("Unknown game");
  expect(() => leagues.submitGuess(anna.id, gameId, { number: 1, pin: null })).toThrow("not started");
  expect(() => leagues.startSpot(anna.id, gameId, { number: 2, candidate: 0 })).toThrow("current spot");
  for (const candidate of [9, -1, "length", null]) {
    expect(() => leagues.startSpot(anna.id, gameId, { number: 1, candidate })).toThrow("start point");
  }
  start(anna, gameId);
  const submit = (guess) => () => leagues.submitGuess(anna.id, gameId, { number: 1, ...guess });
  expect(submit({ pin: FAR, distance: 0 })).toThrow("does not match");
  expect(submit({ pin: { lat: "a", lng: 0 }, distance: 0 })).toThrow("Invalid");
  expect(submit({ distance: 0 })).toThrow("Invalid");
});

test("a repeated guess returns the first result and changes nothing", () => {
  const id = league();
  const { id: gameId } = leagues.openGame(anna, id);
  const { number, spot } = start(anna, gameId);
  clock += 10_000;
  const first = leagues.submitGuess(anna.id, gameId, { number, pin: FAR, distance: distanceKm(spot, FAR) });
  clock += 10_000;
  expect(leagues.submitGuess(anna.id, gameId, { number, pin: spot, distance: 0 })).toEqual(first);
});

test("restarting a round gives everyone new spots and a new attempt, and keeps earlier rounds", () => {
  const id = league({ rounds: 3 });
  play(anna, id, { seconds: 30 });
  clock += DAY;
  play(anna, id);
  const { id: gameId } = leagues.openGame(ben, id);
  const before = leagues.currentSpot(ben.id, gameId).candidates;
  start(ben, gameId);

  expect(leagues.restartRound(anna, id)).toEqual({ games: 2 });
  expect(leagues.view(anna, id).openRound).toMatchObject({ number: 2, status: "new", results: [] });
  expect(() => leagues.currentSpot(ben.id, gameId)).toThrow("Unknown game");
  const again = leagues.openGame(ben, id).id;
  expect(again).not.toBe(gameId);
  expect(leagues.currentSpot(ben.id, again).candidates).not.toEqual(before);
  expect(leagues.view(anna, id).history).toHaveLength(1);
  expect(leagues.restartRound(admin, id)).toEqual({ games: 1 });

  clock = MIDNIGHT + 3 * DAY;
  expect(() => leagues.restartRound(anna, id)).toThrow("No round is open");
});

test("the recap of a closed round shows the answer and everyone's pins", () => {
  const id = league({ rounds: 2, spotsPerRound: 2 });
  const { id: gameId } = leagues.openGame(anna, id);
  const { number, candidates } = leagues.currentSpot(anna.id, gameId);
  const answer = { lat: candidates[0].lat + 0.001, lng: candidates[0].lng };
  leagues.startSpot(anna.id, gameId, { number, candidate: 0, answer });
  leagues.submitGuess(anna.id, gameId, { number, pin: answer, distance: 0 });
  play(ben, id, { spots: 2, misses: 1 });

  // Not while the round is open, and only for members and admins.
  expect(() => leagues.recap(anna, id, 1)).toThrow("when the round has closed");
  clock = MIDNIGHT + DAY + HOUR;
  expect(() => leagues.recap(cas, id, 1)).toThrow("Unknown league");
  expect(() => leagues.recap(anna, id, 2)).toThrow("when the round has closed");
  expect(() => leagues.recap(anna, id, 9)).toThrow("Unknown round");

  const recap = leagues.recap(admin, id, 1);
  expect(recap).toMatchObject({ leagueId: id, leagueName: "Friends", number: 1 });
  expect(recap.spots).toHaveLength(2);
  const [first, second] = recap.spots;
  expect(first.answer).toEqual(answer);
  expect(first.guesses.map((guess) => [guess.name, guess.score, guess.pin === null])).toEqual([
    ["anna", 5000, false],
    ["ben", 0, true],
  ]);
  // Anna did not play spot 2, and Ben's start point stands in for the answer.
  expect(second.guesses.map((guess) => guess.name)).toEqual(["ben"]);
  expect(second.answer).toEqual(second.guesses[0].pin);
});

test("an answer far from the start point is not stored", () => {
  const id = league();
  const { id: gameId } = leagues.openGame(anna, id);
  const { number, candidates } = leagues.currentSpot(anna.id, gameId);
  leagues.startSpot(anna.id, gameId, { number, candidate: 0, answer: FAR });
  leagues.submitGuess(anna.id, gameId, { number, pin: candidates[0], distance: 0 });
  clock = MIDNIGHT + DAY + HOUR;
  expect(leagues.recap(anna, id, 1).spots[0].answer).toEqual(candidates[0]);
});

test("statistics show averages, best and worst guesses and win streaks over closed rounds", () => {
  const id = league({ rounds: 3, spotsPerRound: 2 });
  play(anna, id, { spots: 2 });
  play(ben, id, { spots: 2, misses: 1 });
  clock += DAY;
  play(anna, id, { spots: 2 });
  play(ben, id, { spots: 2, misses: 2 });
  clock += DAY;
  play(ben, id, { spots: 2 });
  // The open third round does not count yet.
  expect(leagues.view(anna, id).statistics).toMatchObject([
    { name: "anna", spots: 4, average: 5000, streak: 2, best: { distance: 0, round: 1 } },
    { name: "ben", spots: 4, average: 1250, streak: 0, worst: { distance: null, round: 1 } },
  ]);
  clock += DAY;
  const ben3 = leagues.view(anna, id).statistics.find((row) => row.name === "ben");
  expect(ben3).toMatchObject({ spots: 6, average: 2500, streak: 1 });
});
