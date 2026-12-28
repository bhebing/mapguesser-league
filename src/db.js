import { Database } from "bun:sqlite";

const VERSION = 2;

const SCHEMA = `
  CREATE TABLE player (
    id INTEGER PRIMARY KEY,
    google_id TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL,
    name TEXT NOT NULL
  );
  CREATE TABLE session (
    token_hash TEXT PRIMARY KEY,
    player_id INTEGER NOT NULL REFERENCES player(id),
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE league (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    map TEXT NOT NULL,
    moving INTEGER NOT NULL,
    zooming INTEGER NOT NULL,
    seconds_per_spot INTEGER
  );
  CREATE TABLE day (
    id INTEGER PRIMARY KEY,
    league_id INTEGER NOT NULL REFERENCES league(id),
    opens_at INTEGER NOT NULL,
    closes_at INTEGER NOT NULL,
    UNIQUE (league_id, opens_at)
  );
  CREATE TABLE round (
    day_id INTEGER NOT NULL REFERENCES day(id),
    number INTEGER NOT NULL,
    place TEXT NOT NULL,
    candidates TEXT NOT NULL,
    PRIMARY KEY (day_id, number)
  );
  -- The unique pair is what enforces one attempt per player per day.
  CREATE TABLE game (
    id TEXT PRIMARY KEY,
    day_id INTEGER NOT NULL REFERENCES day(id),
    player_id INTEGER NOT NULL REFERENCES player(id),
    created_at INTEGER NOT NULL,
    UNIQUE (day_id, player_id)
  );
  CREATE TABLE guess (
    game_id TEXT NOT NULL REFERENCES game(id),
    number INTEGER NOT NULL,
    candidate INTEGER NOT NULL,
    started_at INTEGER NOT NULL,
    submitted_at INTEGER,
    lat REAL,
    lng REAL,
    distance_km REAL,
    score INTEGER,
    PRIMARY KEY (game_id, number)
  );
`;

export function openDatabase(path) {
  const db = new Database(path, { create: true, strict: true });
  const { user_version: version } = db.query("PRAGMA user_version").get();
  if (version > VERSION) throw new Error(`Database version ${version} is newer than this app`);
  if (version < VERSION) {
    db.transaction(() => {
      // Before version 2 there were only anonymous test games, which do not count.
      for (const table of ["guess", "game", "round", "day", "league"]) {
        db.exec(`DROP TABLE IF EXISTS ${table}`);
      }
      db.exec(SCHEMA);
      db.exec(`PRAGMA user_version = ${VERSION}`);
    })();
  }
  db.exec("PRAGMA foreign_keys = ON");
  return db;
}
