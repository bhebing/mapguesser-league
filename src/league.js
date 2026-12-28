import { Database } from "bun:sqlite";
import { distanceKm, scoreFor } from "../public/scoring.js";
import { MAPS, pointNear } from "./maps.js";

export const ROUNDS_PER_DAY = 5;
// Points per round. The first one with imagery is used, so the others are backups.
const CANDIDATES_PER_ROUND = 6;
// How far from a listed place a round may start.
const SPREAD_KM = 3;
// Browsers look for imagery within this distance of a point.
export const SEARCH_RADIUS_KM = 1;
// Extra time for the guess to reach the server.
const GRACE_MS = 5000;
const TIME_ZONE = "Europe/Amsterdam";

// Used once, when the league is created. After that the database is leading.
const DEFAULT_LEAGUE = {
  name: "Friends league",
  map: "world",
  moving: 1,
  zooming: 1,
  secondsPerSpot: 60, // null means no limit
};

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS league (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    map TEXT NOT NULL,
    moving INTEGER NOT NULL,
    zooming INTEGER NOT NULL,
    seconds_per_spot INTEGER
  );
  CREATE TABLE IF NOT EXISTS day (
    id INTEGER PRIMARY KEY,
    league_id INTEGER NOT NULL REFERENCES league(id),
    opens_at INTEGER NOT NULL,
    closes_at INTEGER NOT NULL,
    UNIQUE (league_id, opens_at)
  );
  CREATE TABLE IF NOT EXISTS round (
    day_id INTEGER NOT NULL REFERENCES day(id),
    number INTEGER NOT NULL,
    place TEXT NOT NULL,
    candidates TEXT NOT NULL,
    PRIMARY KEY (day_id, number)
  );
  CREATE TABLE IF NOT EXISTS game (
    id TEXT PRIMARY KEY,
    day_id INTEGER NOT NULL REFERENCES day(id),
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS guess (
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

/** An error that is safe to show to the player. */
export class GameError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function wallClock(ms) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(ms);
  return Object.fromEntries(parts.map(({ type, value }) => [type, Number(value)]));
}

/** Timestamp of local midnight; Date.UTC accepts day numbers past the month end. */
function localMidnight(year, month, day) {
  const utc = Date.UTC(year, month - 1, day);
  const local = wallClock(utc);
  const offset =
    Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second) - utc;
  return utc - offset;
}

/** The league day containing `now`: midnight to midnight, also on clock-change days. */
export function dayWindow(now) {
  const { year, month, day } = wallClock(now);
  return { opensAt: localMidnight(year, month, day), closesAt: localMidnight(year, month, day + 1) };
}

function shuffle(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

const isPoint = (value) =>
  Number.isFinite(value?.lat) &&
  Number.isFinite(value?.lng) &&
  Math.abs(value.lat) <= 90 &&
  Math.abs(value.lng) <= 180;

export function openLeague(path, now = Date.now) {
  const db = new Database(path, { create: true, strict: true });
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(SCHEMA);
  db.query(
    `INSERT INTO league (id, name, map, moving, zooming, seconds_per_spot)
     VALUES (1, $name, $map, $moving, $zooming, $secondsPerSpot) ON CONFLICT DO NOTHING`,
  ).run(DEFAULT_LEAGUE);

  const league = db.query("SELECT * FROM league WHERE id = 1").get();
  const { places, scaleKm, name: mapName } = MAPS[league.map];

  function drawRounds(dayId) {
    // Leave out places from recent days, as long as enough others remain.
    const recentDays = Math.floor(places.length / ROUNDS_PER_DAY) - 2;
    const recent = new Set(
      db
        .query(
          `SELECT place FROM round WHERE day_id IN
             (SELECT id FROM day WHERE league_id = ? AND id <> ? ORDER BY opens_at DESC LIMIT ?)`,
        )
        .all(league.id, dayId, recentDays)
        .map(({ place }) => place),
    );
    const shuffled = shuffle(places);
    const ordered = [
      ...shuffled.filter((place) => !recent.has(place.join())),
      ...shuffled.filter((place) => recent.has(place.join())),
    ];
    const insert = db.query("INSERT INTO round (day_id, number, place, candidates) VALUES (?, ?, ?, ?)");
    for (let i = 0; i < ROUNDS_PER_DAY; i++) {
      // Every candidate of the day is a different place, so spots never repeat.
      const mine = ordered.filter((_, n) => n % ROUNDS_PER_DAY === i).slice(0, CANDIDATES_PER_ROUND);
      const candidates = mine.map((place) => pointNear(place, SPREAD_KM));
      insert.run(dayId, i + 1, mine[0].join(), JSON.stringify(candidates));
    }
  }

  /** Today's day, drawn on first use so no scheduled job is needed. */
  const today = db.transaction(() => {
    const { opensAt, closesAt } = dayWindow(now());
    const find = db.query("SELECT * FROM day WHERE league_id = ? AND opens_at = ?");
    const existing = find.get(league.id, opensAt);
    if (existing) return existing;
    db.query("INSERT INTO day (league_id, opens_at, closes_at) VALUES (?, ?, ?)").run(
      league.id,
      opensAt,
      closesAt,
    );
    const day = find.get(league.id, opensAt);
    drawRounds(day.id);
    return day;
  });

  function getGame(gameId) {
    const game = db.query("SELECT * FROM game WHERE id = ?").get(gameId);
    if (!game) throw new GameError(404, "Unknown game");
    return game;
  }

  const getGuess = (gameId, number) =>
    db.query("SELECT * FROM guess WHERE game_id = ? AND number = ?").get(gameId, number);

  function nextNumber(gameId) {
    const { done } = db
      .query("SELECT COUNT(*) AS done FROM guess WHERE game_id = ? AND submitted_at IS NOT NULL")
      .get(gameId);
    return done + 1;
  }

  function candidatesFor(game, number) {
    const round = db
      .query("SELECT candidates FROM round WHERE day_id = ? AND number = ?")
      .get(game.day_id, number);
    if (!round) throw new GameError(409, "This game is finished");
    return JSON.parse(round.candidates);
  }

  function timing(startedAt, submittedAt) {
    const elapsedMs = submittedAt - startedAt;
    const limitMs = league.seconds_per_spot === null ? Infinity : league.seconds_per_spot * 1000;
    return { late: elapsedMs > limitMs + GRACE_MS, seconds: Math.min(elapsedMs, limitMs) / 1000 };
  }

  function resultOf(guess) {
    const { total } = db
      .query("SELECT SUM(score) AS total FROM guess WHERE game_id = ?")
      .get(guess.game_id);
    return {
      ...timing(guess.started_at, guess.submitted_at),
      score: guess.score,
      total,
      finished: guess.number === ROUNDS_PER_DAY,
    };
  }

  return {
    info() {
      return {
        league: league.name,
        map: mapName,
        rounds: ROUNDS_PER_DAY,
        secondsPerSpot: league.seconds_per_spot,
        moving: Boolean(league.moving),
        zooming: Boolean(league.zooming),
        closesAt: today().closes_at,
      };
    },

    createGame() {
      const id = crypto.randomUUID();
      db.query("INSERT INTO game (id, day_id, created_at) VALUES (?, ?, ?)").run(id, today().id, now());
      return { id };
    },

    /** Start points for the round the player should play now. */
    currentRound(gameId) {
      const game = getGame(gameId);
      const number = nextNumber(gameId);
      return { number, candidates: candidatesFor(game, number) };
    },

    /** Starts the clock, once the player can see the spot. Repeating it changes nothing. */
    startRound(gameId, { number, candidate } = {}) {
      const game = getGame(gameId);
      if (number !== nextNumber(gameId)) throw new GameError(409, "This is not the current round");
      if (!Object.hasOwn(candidatesFor(game, number), candidate) || !Number.isInteger(candidate)) {
        throw new GameError(400, "Invalid start point");
      }
      db.query(
        `INSERT INTO guess (game_id, number, candidate, started_at)
         VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      ).run(gameId, number, candidate, now());
      return { startedAt: getGuess(gameId, number).started_at };
    },

    /** `pin` is null when the time ran out before a pin was placed. */
    submitGuess(gameId, { number, pin, distance } = {}) {
      const game = getGame(gameId);
      const guess = Number.isInteger(number) ? getGuess(gameId, number) : null;
      if (!guess) throw new GameError(409, "This round has not started");
      // A repeated request (after a lost connection) gets the stored result; nothing changes.
      if (guess.submitted_at !== null) return resultOf(guess);

      const submittedAt = now();
      const { late } = timing(guess.started_at, submittedAt);
      let score = 0;

      if (pin !== null) {
        if (!isPoint(pin) || !Number.isFinite(distance) || distance < 0) {
          throw new GameError(400, "Invalid guess");
        }
        // The image is within the search radius of our own point, so both distances must agree.
        const expected = distanceKm(candidatesFor(game, number)[guess.candidate], pin);
        if (Math.abs(expected - distance) > SEARCH_RADIUS_KM + 0.1) {
          throw new GameError(400, "The distance does not match the guess");
        }
        if (!late) score = scoreFor(distance, scaleKm);
      }

      db.query(
        `UPDATE guess SET submitted_at = $submittedAt, lat = $lat, lng = $lng,
           distance_km = $distance, score = $score
         WHERE game_id = $gameId AND number = $number`,
      ).run({
        submittedAt,
        lat: pin?.lat ?? null,
        lng: pin?.lng ?? null,
        distance: pin ? distance : null,
        score,
        gameId,
        number,
      });

      return resultOf(getGuess(gameId, number));
    },

    close: () => db.close(),
  };
}
