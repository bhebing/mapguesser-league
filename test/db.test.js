import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { MIGRATIONS, openDatabase } from "../src/db.js";

const dirs = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function dbPath() {
  const dir = mkdtempSync(join(tmpdir(), "league-db-"));
  dirs.push(dir);
  return join(dir, "league.db");
}

function withPlayer(path) {
  const db = openDatabase(path);
  db.query("INSERT INTO player (google_id, email, name) VALUES ('1', 'anna@example.com', 'Anna')").run();
  db.close();
}

const version = (db) => db.query("PRAGMA user_version").get().user_version;

const addNickname = (db) => db.exec("ALTER TABLE player ADD COLUMN nickname TEXT");

test("a migration keeps existing rows and raises the version", () => {
  const path = dbPath();
  withPlayer(path);
  const db = openDatabase(path, [...MIGRATIONS, addNickname]);
  expect(db.query("SELECT name, nickname FROM player").all()).toEqual([{ name: "Anna", nickname: null }]);
  expect(version(db)).toBe(2 + MIGRATIONS.length + 1);
});

test("a copy is kept from before the upgrade", () => {
  const path = dbPath();
  withPlayer(path);
  openDatabase(path, [...MIGRATIONS, addNickname]).close();
  const copy = new Database(`${path}.before-v${2 + MIGRATIONS.length + 1}`, { readonly: true });
  expect(copy.query("SELECT name FROM player").all()).toEqual([{ name: "Anna" }]);
  expect(version(copy)).toBe(2 + MIGRATIONS.length);
});

test("opening an up-to-date database changes nothing", () => {
  const path = dbPath();
  withPlayer(path);
  openDatabase(path).close();
  expect(existsSync(`${path}.before-v${2 + MIGRATIONS.length}`)).toBe(false);
  expect(openDatabase(path).query("SELECT COUNT(*) AS n FROM player").get().n).toBe(1);
});

test("a failing migration leaves the database as it was", () => {
  const path = dbPath();
  withPlayer(path);
  const failing = (db) => {
    addNickname(db);
    throw new Error("oops");
  };
  expect(() => openDatabase(path, [...MIGRATIONS, failing])).toThrow("oops");
  expect(() => openDatabase(path, [...MIGRATIONS, failing])).toThrow("oops");
  const db = openDatabase(path);
  expect(version(db)).toBe(2 + MIGRATIONS.length);
  expect(db.query("SELECT * FROM player").all()).toEqual([
    { id: 1, google_id: "1", email: "anna@example.com", name: "Anna" },
  ]);
});

test("a migration that breaks references is refused", () => {
  const path = dbPath();
  const db = openDatabase(path);
  db.query("INSERT INTO player (google_id, email, name) VALUES ('1', 'a@example.com', 'A')").run();
  db.query("INSERT INTO session VALUES ('h', 1, 0)").run();
  db.close();
  const dropPlayers = (db) => db.exec("DELETE FROM player");
  expect(() => openDatabase(path, [...MIGRATIONS, dropPlayers])).toThrow("broke 1 references");
  expect(openDatabase(path).query("SELECT COUNT(*) AS n FROM player").get().n).toBe(1);
});

test("a database from a newer app is refused", () => {
  const path = dbPath();
  openDatabase(path, [...MIGRATIONS, addNickname]).close();
  expect(() => openDatabase(path)).toThrow("newer than this app");
});

test("a database from before the baseline starts over", () => {
  const path = dbPath();
  const old = new Database(path);
  old.exec("CREATE TABLE game (id TEXT PRIMARY KEY, anonymous INTEGER); PRAGMA user_version = 1");
  old.close();
  const db = openDatabase(path);
  expect(version(db)).toBe(2 + MIGRATIONS.length);
  expect(db.query("SELECT name FROM pragma_table_info('game')").all().map((c) => c.name)).toContain("player_id");
});

test("migration 4 turns days into rounds of a finished league, with everyone as a member", () => {
  const path = dbPath();
  const old = openDatabase(path, MIGRATIONS.slice(0, 1));
  old.exec(`
    INSERT INTO player (id, google_id, email, name) VALUES (1, 'a', 'anna@example.com', 'Anna'), (2, 'b', 'ben@example.com', 'Ben');
    INSERT INTO league (id, name, map, moving, zooming, seconds_per_spot) VALUES (1, 'Friends league', 'world', 1, 1, 60);
    INSERT INTO day (id, league_id, opens_at, closes_at) VALUES (7, 1, 2000, 3000), (5, 1, 1000, 2000);
    INSERT INTO round (day_id, number, place, candidates) VALUES (5, 1, '1,2', '[]'), (7, 1, '3,4', '[]');
    INSERT INTO game (id, day_id, player_id, created_at) VALUES ('g', 7, 2, 2100);
    INSERT INTO guess (game_id, number, candidate, started_at) VALUES ('g', 1, 0, 2200);
  `);
  old.close();

  const db = openDatabase(path, MIGRATIONS.slice(0, 2));
  expect(version(db)).toBe(4);
  expect(db.query("SELECT id, number, opens_at FROM round ORDER BY number").all()).toEqual([
    { id: 5, number: 1, opens_at: 1000 },
    { id: 7, number: 2, opens_at: 2000 },
  ]);
  expect(db.query("SELECT round_id, place FROM spot ORDER BY round_id").all()).toEqual([
    { round_id: 5, place: "1,2" },
    { round_id: 7, place: "3,4" },
  ]);
  expect(db.query("SELECT round_id FROM game").get()).toEqual({ round_id: 7 });
  expect(db.query("SELECT name, owner_id, rounds, round_days, spots_per_round, panning, created_at FROM league").get()).toEqual({
    name: "Friends league",
    owner_id: null,
    rounds: 2,
    round_days: 1,
    spots_per_round: 5,
    panning: 1,
    created_at: 1000,
  });
  expect(db.query("SELECT player_id FROM league_member ORDER BY player_id").all()).toEqual([
    { player_id: 1 },
    { player_id: 2 },
  ]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
});

test("migration 4 drops a league that never had a day", () => {
  const path = dbPath();
  const old = openDatabase(path, MIGRATIONS.slice(0, 1));
  old.exec("INSERT INTO league (id, name, map, moving, zooming, seconds_per_spot) VALUES (1, 'Friends league', 'world', 1, 1, 60)");
  old.close();
  expect(openDatabase(path).query("SELECT COUNT(*) AS n FROM league").get().n).toBe(0);
});

test("migration 5 keeps guesses and adds where the answer was", () => {
  const path = dbPath();
  const old = openDatabase(path, MIGRATIONS.slice(0, 2));
  old.exec(`
    INSERT INTO player (id, google_id, email, name) VALUES (1, 'g1', 'a@example.com', 'Anna');
    INSERT INTO league (id, name, map, moving, zooming, seconds_per_spot, created_at) VALUES (1, 'L', 'world', 1, 1, 60, 0);
    INSERT INTO round (id, league_id, number, opens_at, closes_at) VALUES (1, 1, 1, 0, 10);
    INSERT INTO game (id, round_id, player_id, created_at) VALUES ('g', 1, 1, 0);
    INSERT INTO guess (game_id, number, candidate, started_at, score) VALUES ('g', 1, 0, 1, 4000);
  `);
  old.close();
  const db = openDatabase(path);
  expect(version(db)).toBe(5);
  expect(db.query("SELECT score, answer_lat, answer_lng FROM guess").all()).toEqual([
    { score: 4000, answer_lat: null, answer_lng: null },
  ]);
});
