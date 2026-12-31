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

  // 4: leagues that players start. A "day" becomes a round of a league, and a
  // "round" becomes a spot. The existing league keeps its days as its rounds.
  (db) => {
    db.exec(`
      ALTER TABLE round RENAME TO spot;
      ALTER TABLE spot RENAME COLUMN day_id TO round_id;
      ALTER TABLE day RENAME TO round;
      ALTER TABLE game RENAME COLUMN day_id TO round_id;
      ALTER TABLE round ADD COLUMN number INTEGER NOT NULL DEFAULT 0;
      UPDATE round SET number = (
        SELECT COUNT(*) FROM round AS earlier
        WHERE earlier.league_id = round.league_id AND earlier.opens_at <= round.opens_at
      );
      CREATE UNIQUE INDEX round_number ON round (league_id, number);

      -- A league that never had a day was only created by starting the app.
      DELETE FROM league WHERE id NOT IN (SELECT league_id FROM round);
      ALTER TABLE league ADD COLUMN owner_id INTEGER REFERENCES player(id);
      ALTER TABLE league ADD COLUMN rounds INTEGER NOT NULL DEFAULT 5;
      ALTER TABLE league ADD COLUMN round_days INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE league ADD COLUMN spots_per_round INTEGER NOT NULL DEFAULT 5;
      ALTER TABLE league ADD COLUMN panning INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE league ADD COLUMN join_code TEXT;
      ALTER TABLE league ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
      UPDATE league SET
        rounds = (SELECT COUNT(*) FROM round WHERE league_id = league.id),
        created_at = (SELECT MIN(opens_at) FROM round WHERE league_id = league.id);
      CREATE UNIQUE INDEX league_join_code ON league (join_code);
      CREATE INDEX league_owner ON league (owner_id);

      CREATE TABLE league_member (
        league_id INTEGER NOT NULL REFERENCES league(id),
        player_id INTEGER NOT NULL REFERENCES player(id),
        joined_at INTEGER NOT NULL,
        PRIMARY KEY (league_id, player_id)
      );
      INSERT INTO league_member (league_id, player_id, joined_at)
        SELECT league.id, player.id, league.created_at FROM league, player;
    `);
  },

  // 5: where the player's Street View was, for the round recap. Empty for
  // spots played before; the recap then uses the start point.
  (db) =>
    db.exec(`
      ALTER TABLE guess ADD COLUMN answer_lat REAL;
      ALTER TABLE guess ADD COLUMN answer_lng REAL;
    `),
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
