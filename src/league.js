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

export function createLeague(db, now = Date.now) {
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

  /** The player's own game with its day. Other players' games look like unknown ones. */
  function getGame(gameId, playerId) {
    const game = db
      .query(
        `SELECT game.id, day_id, closes_at FROM game JOIN day ON day.id = day_id
         WHERE game.id = ? AND player_id = ?`,
      )
      .get(gameId, playerId);
    if (!game) throw new GameError(404, "Unknown game");
    return game;
  }

  function getOpenGame(gameId, playerId) {
    const game = getGame(gameId, playerId);
    if (now() >= game.closes_at) throw new GameError(410, "This day is closed");
    return game;
  }

  const getGuess = (gameId, number) =>
    db.query("SELECT * FROM guess WHERE game_id = ? AND number = ?").get(gameId, number);

  const submittedGuesses = (gameId) =>
    db
      .query("SELECT * FROM guess WHERE game_id = ? AND submitted_at IS NOT NULL ORDER BY number")
      .all(gameId);

  const nextNumber = (gameId) => submittedGuesses(gameId).length + 1;

  function candidatesFor(game, number) {
    const round = db
      .query("SELECT candidates FROM round WHERE day_id = ? AND number = ?")
      .get(game.day_id, number);
    if (!round) throw new GameError(409, "This game is finished");
    return JSON.parse(round.candidates);
  }

  /** A round ends at its time limit or when the day closes, whichever is first. */
  function deadline(startedAt, closesAt) {
    const limit = league.seconds_per_spot;
    return limit === null ? closesAt : Math.min(startedAt + limit * 1000, closesAt);
  }

  const secondsUsed = (guess, closesAt) =>
    (Math.min(guess.submitted_at, deadline(guess.started_at, closesAt)) - guess.started_at) / 1000;

  function summarize(guess, closesAt) {
    return {
      number: guess.number,
      distance: guess.distance_km,
      score: guess.score,
      seconds: secondsUsed(guess, closesAt),
      late: guess.submitted_at > deadline(guess.started_at, closesAt) + GRACE_MS,
    };
  }

  /** Everyone who played this day, best first. Ties go to the fastest player. */
  function ranking(day) {
    const games = db
      .query(
        `SELECT game.id, player_id AS playerId, name FROM game
         JOIN player ON player.id = player_id WHERE day_id = ?`,
      )
      .all(day.id);
    const ranked = games
      .map(({ id, ...player }) => {
        const guesses = submittedGuesses(id);
        const unplayed = ROUNDS_PER_DAY - guesses.length;
        return {
          ...player,
          finished: unplayed === 0,
          total: guesses.reduce((sum, { score }) => sum + score, 0),
          // Unplayed spots count as the full time, so stopping early cannot win a tie.
          seconds:
            guesses.reduce((sum, guess) => sum + secondsUsed(guess, day.closes_at), 0) +
            unplayed * (league.seconds_per_spot ?? 86_400),
        };
      })
      .sort((a, b) => b.total - a.total || a.seconds - b.seconds);
    const best = ranked[0];
    return ranked.map((entry) => ({
      ...entry,
      winner: best.total > 0 && entry.total === best.total && entry.seconds === best.seconds,
    }));
  }

  /** Daily wins and total points over all closed days. */
  function standings(closedRankings) {
    const rows = new Map();
    for (const { playerId, name, total, winner } of closedRankings.flat()) {
      const row = rows.get(playerId) ?? { playerId, name, days: 0, wins: 0, points: 0 };
      row.days += 1;
      row.wins += winner ? 1 : 0;
      row.points += total;
      rows.set(playerId, row);
    }
    return [...rows.values()].sort((a, b) => b.wins - a.wins || b.points - a.points);
  }

  return {
    /** Everything for the home screen, without scores the player may not see yet. */
    home(playerId) {
      const day = today();
      const todayRanking = ranking(day);
      const mine = todayRanking.find((entry) => entry.playerId === playerId);
      const finished = Boolean(mine?.finished);
      const myGame = db
        .query("SELECT id FROM game WHERE day_id = ? AND player_id = ?")
        .get(day.id, playerId);

      const others = db
        .query("SELECT id AS playerId, name FROM player ORDER BY name")
        .all()
        .filter((player) => !todayRanking.some((entry) => entry.playerId === player.playerId));
      const visible = todayRanking.map(({ playerId: id, name, finished: done, total, seconds }) => ({
        playerId: id,
        name,
        status: done ? "finished" : "playing",
        ...(finished && done && { total, seconds }),
      }));
      // The order would give the ranking away before the player has finished.
      if (!finished) visible.sort((a, b) => a.name.localeCompare(b.name));

      const closed = db
        .query("SELECT * FROM day WHERE league_id = ? AND closes_at <= ? ORDER BY opens_at DESC")
        .all(league.id, now())
        .map((closedDay) => ({ opensAt: closedDay.opens_at, ranking: ranking(closedDay) }))
        .filter((entry) => entry.ranking.length > 0);

      return {
        league: league.name,
        map: mapName,
        rounds: ROUNDS_PER_DAY,
        secondsPerSpot: league.seconds_per_spot,
        moving: Boolean(league.moving),
        zooming: Boolean(league.zooming),
        status: finished ? "finished" : mine ? "playing" : "new",
        results: finished
          ? submittedGuesses(myGame.id).map((guess) => summarize(guess, day.closes_at))
          : [],
        today: [...visible, ...others.map((player) => ({ ...player, status: "waiting" }))],
        lastDay: closed[0] ?? null,
        standings: standings(closed.map((entry) => entry.ranking)),
      };
    },

    /**
     * Throws away today's spots and games and draws new spots, so everyone can
     * play today again. Earlier days stay. Returns how many games were removed.
     */
    restartToday() {
      return db.transaction(() => {
        const { id } = today();
        const games = db.query("SELECT COUNT(*) AS n FROM game WHERE day_id = ?").get(id).n;
        db.query("DELETE FROM guess WHERE game_id IN (SELECT id FROM game WHERE day_id = ?)").run(id);
        db.query("DELETE FROM game WHERE day_id = ?").run(id);
        db.query("DELETE FROM round WHERE day_id = ?").run(id);
        db.query("DELETE FROM day WHERE id = ?").run(id);
        today();
        return { games };
      })();
    },

    /** Starts today's game, or returns the one already started. */
    openGame(playerId) {
      const day = today();
      db.query(
        `INSERT INTO game (id, day_id, player_id, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (day_id, player_id) DO NOTHING`,
      ).run(crypto.randomUUID(), day.id, playerId, now());
      return db
        .query("SELECT id FROM game WHERE day_id = ? AND player_id = ?")
        .get(day.id, playerId);
    },

    /** Start points for the round the player should play now. */
    currentRound(playerId, gameId) {
      const game = getOpenGame(gameId, playerId);
      const number = nextNumber(gameId);
      const candidates = candidatesFor(game, number);
      const total = submittedGuesses(gameId).reduce((sum, { score }) => sum + score, 0);
      return { number, candidates, total };
    },

    /** Starts the clock, once the player can see the spot. Repeating it does not reset the clock. */
    startRound(playerId, gameId, { number, candidate } = {}) {
      const game = getOpenGame(gameId, playerId);
      if (number !== nextNumber(gameId)) throw new GameError(409, "This is not the current round");
      if (!Number.isInteger(candidate) || !Object.hasOwn(candidatesFor(game, number), candidate)) {
        throw new GameError(400, "Invalid start point");
      }
      db.query(
        `INSERT INTO guess (game_id, number, candidate, started_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (game_id, number) DO UPDATE SET candidate = excluded.candidate`,
      ).run(gameId, number, candidate, now());
      if (league.seconds_per_spot === null) return { remainingMs: null };
      const end = deadline(getGuess(gameId, number).started_at, game.closes_at);
      return { remainingMs: Math.max(0, end - now()) };
    },

    /** `pin` is null when the time ran out before a pin was placed. */
    submitGuess(playerId, gameId, { number, pin, distance } = {}) {
      const game = getGame(gameId, playerId);
      const guess = Number.isInteger(number) ? getGuess(gameId, number) : null;
      if (!guess) throw new GameError(409, "This round has not started");

      // A repeated request (after a lost connection) gets the stored result; nothing changes.
      if (guess.submitted_at === null) {
        const submittedAt = now();
        // After closing time plus the grace period, the day's result is final.
        if (submittedAt > game.closes_at + GRACE_MS) throw new GameError(410, "This day is closed");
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
          if (submittedAt <= deadline(guess.started_at, game.closes_at) + GRACE_MS) {
            score = scoreFor(distance, scaleKm);
          }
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
      }

      return {
        ...summarize(getGuess(gameId, number), game.closes_at),
        total: submittedGuesses(gameId).reduce((sum, { score }) => sum + score, 0),
        finished: number === ROUNDS_PER_DAY,
      };
    },
  };
}
