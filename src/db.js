import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";

/** Databases older than this hold only anonymous test games and are started over. */
const BASELINE = 2;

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

/**
 * Changes after the baseline schema, oldest first. Entry i takes a database
 * from version BASELINE + i to BASELINE + i + 1 and must keep existing rows.
 * Only ever append: never edit or remove an entry that has been deployed.
 */
export const MIGRATIONS = [
  // 3: invited players, managed on the admin page instead of in ALLOWED_EMAILS.
  (db) =>
    db.exec(`CREATE TABLE member (
      email TEXT PRIMARY KEY,
      added_at INTEGER NOT NULL
    )`),
];

export function openDatabase(path, migrations = MIGRATIONS) {
  const db = new Database(path, { create: true, strict: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");
  migrate(db, path, migrations);
  db.exec("PRAGMA foreign_keys = ON");
  return db;
}

function migrate(db, path, migrations) {
  const latest = BASELINE + migrations.length;
  let { user_version: version } = db.query("PRAGMA user_version").get();
  if (version > latest) throw new Error(`Database version ${version} is newer than this app`);
  if (version === latest) return;

  if (version < BASELINE) {
    db.transaction(() => {
      for (const table of ["guess", "game", "round", "day", "league"]) {
        db.exec(`DROP TABLE IF EXISTS ${table}`);
      }
      db.exec(SCHEMA);
      db.exec(`PRAGMA user_version = ${BASELINE}`);
    })();
    version = BASELINE;
  } else if (path !== ":memory:" && !existsSync(`${path}.before-v${latest}`)) {
    // A copy from before the upgrade, to go back to if a migration turns out wrong.
    // An existing copy is from before an earlier failed attempt, so it is kept.
    db.query("VACUUM INTO ?").run(`${path}.before-v${latest}`);
  }

  // Off while migrating, so a table can be rebuilt; checked before each commit.
  db.exec("PRAGMA foreign_keys = OFF");
  for (; version < latest; version++) {
    db.transaction(() => {
      migrations[version - BASELINE](db);
      const broken = db.query("PRAGMA foreign_key_check").all();
      if (broken.length > 0) throw new Error(`Migration to version ${version + 1} broke ${broken.length} references`);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    })();
  }
}
