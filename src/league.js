import { distanceKm, scoreFor } from "../public/scoring.js";
import { MAPS, mapBounds, pointNear } from "./maps.js";

// Start points per spot. The first one with imagery is used, so the others are backups.
const CANDIDATES_PER_SPOT = 6;
// Browsers look for imagery within this distance of a point.
export const SEARCH_RADIUS_KM = 1;
// Extra time for the guess to reach the server.
const GRACE_MS = 5000;
const TIME_ZONE = "Europe/Amsterdam";
const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const DEFAULT_SETTINGS = {
  name: "",
  map: "world",
  rounds: 5,
  roundDays: 1,
  spotsPerRound: 5,
  secondsPerSpot: 120, // null means no limit
  moving: true,
  panning: true,
  zooming: true,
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

/** The calendar day containing `now`: midnight to midnight, also on clock-change days. */
export function dayWindow(now) {
  const { year, month, day } = wallClock(now);
  return { opensAt: localMidnight(year, month, day), closesAt: localMidnight(year, month, day + 1) };
}

const HOUR_MS = 3_600_000;

/**
 * When the rounds of a league started at `now` open and close, back to back.
 * "midnight": from the next midnight, each round ending at midnight.
 * "now": from this moment, each round exactly 24 hours per day long.
 */
export function roundWindows(now, rounds, roundDays, from) {
  if (from === "now") {
    const length = roundDays * 24 * HOUR_MS;
    return Array.from({ length: rounds }, (_, i) => ({
      number: i + 1,
      opensAt: now + i * length,
      closesAt: now + (i + 1) * length,
    }));
  }
  const { year, month, day } = wallClock(now);
  return Array.from({ length: rounds }, (_, i) => ({
    number: i + 1,
    opensAt: localMidnight(year, month, day + 1 + i * roundDays),
    closesAt: localMidnight(year, month, day + 1 + (i + 1) * roundDays),
  }));
}

/** Places in random order, those with a bigger weight (bigger towns) more likely first. */
const weightedShuffle = (places) =>
  places
    .map((place) => ({ place, key: Math.random() ** (1 / (place[2] ?? 1)) }))
    .sort((a, b) => b.key - a.key)
    .map(({ place }) => place);

/** A map by id; a map that no longer exists falls back to World, so old leagues keep working. */
const mapOf = (id) => MAPS[id] ?? MAPS.world;

/** How a place is stored with a spot, and recognised in earlier rounds: "lat,lng". */
const placeKey = ([lat, lng]) => `${lat},${lng}`;

const isPoint = (value) =>
  Number.isFinite(value?.lat) &&
  Number.isFinite(value?.lng) &&
  Math.abs(value.lat) <= 90 &&
  Math.abs(value.lng) <= 180;

function wholeNumber(value, min, max, label) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new GameError(400, `${label} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

function flag(value, label) {
  if (typeof value !== "boolean") throw new GameError(400, `${label} must be on or off`);
  return value;
}

/** Checks league settings from a player; missing ones are taken from `base`. */
export function checkSettings(input, base = DEFAULT_SETTINGS) {
  if (input === null || typeof input !== "object") throw new GameError(400, "Invalid settings");
  const merged = { ...base, ...input };
  const name = typeof merged.name === "string" ? merged.name.trim().replace(/\s+/g, " ") : "";
  if (name.length < 1 || name.length > 40) throw new GameError(400, "The name must be 1 to 40 characters");
  if (typeof merged.map !== "string" || !Object.hasOwn(MAPS, merged.map)) {
    throw new GameError(400, "Unknown map");
  }
  const secondsPerSpot =
    merged.secondsPerSpot === null ? null : wholeNumber(merged.secondsPerSpot, 10, 300, "Time per spot");
  const panning = flag(merged.panning, "Panning");
  return {
    name,
    map: merged.map,
    rounds: wholeNumber(merged.rounds, 1, 10, "Rounds"),
    roundDays: wholeNumber(merged.roundDays, 1, 3, "Round length in days"),
    spotsPerRound: wholeNumber(merged.spotsPerRound, 1, 10, "Spots per round"),
    secondsPerSpot,
    // Without panning, the view cannot be used to move either.
    moving: flag(merged.moving, "Moving") && panning,
    panning,
    zooming: flag(merged.zooming, "Zooming"),
  };
}

const settingsOf = (league) => ({
  name: league.name,
  map: league.map,
  rounds: league.rounds,
  roundDays: league.round_days,
  spotsPerRound: league.spots_per_round,
  secondsPerSpot: league.seconds_per_spot,
  moving: Boolean(league.moving),
  panning: Boolean(league.panning),
  zooming: Boolean(league.zooming),
});

const newCode = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) => CODE_LETTERS[n % CODE_LETTERS.length]).join("");

/** The maps a league can use, for the settings form. */
export const MAP_CHOICES = Object.entries(MAPS)
  .map(([id, { name, group }]) => ({ id, name, group }))
  .sort((a, b) => a.name.localeCompare(b.name));

const statusOrder = { running: 0, waiting: 1, draft: 2, finished: 3 };

/**
 * Leagues that players start. A league has rounds that follow each other; a
 * round has spots and each member plays it once. `actor` is the signed-in
 * player: { id, admin }. Site admins can see and manage every league.
 */
export function createLeagues(db, { now = Date.now } = {}) {
  const getLeague = (id) =>
    Number.isInteger(id) ? db.query("SELECT * FROM league WHERE id = ?").get(id) : null;
  const roundsOf = (leagueId) =>
    db.query("SELECT * FROM round WHERE league_id = ? ORDER BY number").all(leagueId);
  const isMember = (leagueId, playerId) =>
    db.query("SELECT 1 FROM league_member WHERE league_id = ? AND player_id = ?").get(leagueId, playerId) !==
    null;
  const membersOf = (leagueId) =>
    db
      .query(
        `SELECT player.id AS playerId, player.name FROM league_member
         JOIN player ON player.id = player_id WHERE league_id = ? ORDER BY player.name`,
      )
      .all(leagueId);
  const gameOf = (roundId, playerId) =>
    db.query("SELECT id FROM game WHERE round_id = ? AND player_id = ?").get(roundId, playerId);

  function statusOf(rounds) {
    if (rounds.length === 0) return "draft";
    if (now() < rounds[0].opens_at) return "waiting";
    if (now() >= rounds.at(-1).closes_at) return "finished";
    return "running";
  }

  const openRound = (rounds) => rounds.find((r) => r.opens_at <= now() && now() < r.closes_at) ?? null;

  /** The league, if the actor may see it: its members and site admins. */
  function visibleLeague(actor, leagueId) {
    const league = getLeague(leagueId);
    if (!league || !(actor.admin || isMember(league.id, actor.id))) throw new GameError(404, "Unknown league");
    return league;
  }

  /** The league, if the actor may manage it: its owner and site admins. */
  function managedLeague(actor, leagueId) {
    const league = visibleLeague(actor, leagueId);
    if (!actor.admin && league.owner_id !== actor.id) throw new GameError(403, "Only the owner can do this");
    return league;
  }

  /** Whether the player may not start another league: they own one that has not finished. Site admins may own any number. */
  const atLeagueLimit = (player) => !player.admin && ownsUnfinished(player.id);
  const ownsUnfinished = (playerId) =>
    db
      .query("SELECT id FROM league WHERE owner_id = ?")
      .all(playerId)
      .some(({ id }) => statusOf(roundsOf(id)) !== "finished");

  function drawSpots(league, roundId, usedPlaces) {
    const { places, spreadKm } = mapOf(league.map);
    const count = league.spots_per_round;
    const shuffled = weightedShuffle(places);
    // Places that earlier rounds of the league did not use come first.
    const ordered = [
      ...shuffled.filter((place) => !usedPlaces.has(placeKey(place))),
      ...shuffled.filter((place) => usedPlaces.has(placeKey(place))),
    ];
    const insert = db.query("INSERT INTO spot (round_id, number, place, candidates) VALUES (?, ?, ?, ?)");
    for (let i = 0; i < count; i++) {
      // Every candidate of the round is a different place, so spots within a round never repeat.
      const mine = ordered.filter((_, n) => n % count === i).slice(0, CANDIDATES_PER_SPOT);
      const candidates = mine.map((place) => pointNear(place, spreadKm));
      insert.run(roundId, i + 1, placeKey(mine[0]), JSON.stringify(candidates));
      usedPlaces.add(placeKey(mine[0]));
    }
  }

  const usedPlacesOf = (leagueId) =>
    new Set(
      db
        .query("SELECT place FROM spot WHERE round_id IN (SELECT id FROM round WHERE league_id = ?)")
        .all(leagueId)
        .map(({ place }) => place),
    );

  /** The player's own game with its round and league. Other players' games look like unknown ones. */
  function getGame(gameId, playerId) {
    const game = db
      .query(
        `SELECT game.id, game.round_id, round.closes_at, league.seconds_per_spot,
           league.spots_per_round, league.map
         FROM game JOIN round ON round.id = game.round_id JOIN league ON league.id = round.league_id
         WHERE game.id = ? AND player_id = ?`,
      )
      .get(gameId, playerId);
    if (!game) throw new GameError(404, "Unknown game");
    return game;
  }

  function getOpenGame(gameId, playerId) {
    const game = getGame(gameId, playerId);
    if (now() >= game.closes_at) throw new GameError(410, "This round is closed");
    return game;
  }

  const getGuess = (gameId, number) =>
    db.query("SELECT * FROM guess WHERE game_id = ? AND number = ?").get(gameId, number);

  const submittedGuesses = (gameId) =>
    db
      .query("SELECT * FROM guess WHERE game_id = ? AND submitted_at IS NOT NULL ORDER BY number")
      .all(gameId);

  const totalOf = (gameId) => submittedGuesses(gameId).reduce((sum, { score }) => sum + score, 0);
  const nextNumber = (gameId) => submittedGuesses(gameId).length + 1;

  function candidatesFor(game, number) {
    const spot = db
      .query("SELECT candidates FROM spot WHERE round_id = ? AND number = ?")
      .get(game.round_id, number);
    if (!spot) throw new GameError(409, "This game is finished");
    return JSON.parse(spot.candidates);
  }

  /** A spot ends at its time limit or when the round closes, whichever is first. */
  const deadline = (limit, startedAt, closesAt) =>
    limit === null ? closesAt : Math.min(startedAt + limit * 1000, closesAt);

  const secondsUsed = (limit, guess, closesAt) =>
    (Math.min(guess.submitted_at, deadline(limit, guess.started_at, closesAt)) - guess.started_at) / 1000;

  const summarize = (limit, guess, closesAt) => ({
    number: guess.number,
    distance: guess.distance_km,
    score: guess.score,
    seconds: secondsUsed(limit, guess, closesAt),
    late: guess.submitted_at > deadline(limit, guess.started_at, closesAt) + GRACE_MS,
  });

  /** Everyone who played this round, best first. Ties go to the fastest player. */
  function ranking(league, round) {
    const limit = league.seconds_per_spot;
    const ranked = db
      .query(
        `SELECT game.id, player_id AS playerId, name FROM game
         JOIN player ON player.id = player_id WHERE round_id = ?`,
      )
      .all(round.id)
      .map(({ id, ...player }) => {
        const guesses = submittedGuesses(id);
        const unplayed = Math.max(0, league.spots_per_round - guesses.length);
        return {
          ...player,
          finished: unplayed === 0,
          total: guesses.reduce((sum, { score }) => sum + score, 0),
          // Unplayed spots count as the full time, so stopping early cannot win a tie.
          seconds:
            guesses.reduce((sum, guess) => sum + secondsUsed(limit, guess, round.closes_at), 0) +
            unplayed * (limit ?? 86_400),
        };
      })
      .sort((a, b) => b.total - a.total || a.seconds - b.seconds);
    const best = ranked[0];
    return ranked.map((entry) => ({
      ...entry,
      winner: best.total > 0 && entry.total === best.total && entry.seconds === best.seconds,
    }));
  }

  /** Total points over the closed rounds; round wins break ties. Missed rounds score 0. */
  function standings(leagueId, closed) {
    const rows = new Map(
      membersOf(leagueId).map((member) => [member.playerId, { ...member, played: 0, wins: 0, points: 0 }]),
    );
    // Players who were removed from the league keep their results.
    for (const { playerId, name, total, winner } of closed.flatMap((round) => round.ranking)) {
      const row = rows.get(playerId) ?? { playerId, name, played: 0, wins: 0, points: 0 };
      row.played += 1;
      row.wins += winner ? 1 : 0;
      row.points += total;
      rows.set(playerId, row);
    }
    return [...rows.values()].sort(
      (a, b) => b.points - a.points || b.wins - a.wins || a.name.localeCompare(b.name),
    );
  }

  /** The open round as the player sees it: their status and results, and who else played. */
  function openRoundView(league, round, playerId) {
    const roundRanking = ranking(league, round);
    const mine = roundRanking.find((entry) => entry.playerId === playerId);
    const finished = Boolean(mine?.finished);
    const visible = roundRanking.map(({ playerId: id, name, finished: done, total, seconds }) => ({
      playerId: id,
      name,
      status: done ? "finished" : "playing",
      ...(finished && done && { total, seconds }),
    }));
    // The order would give the ranking away before the player has finished.
    if (!finished) visible.sort((a, b) => a.name.localeCompare(b.name));
    const waiting = membersOf(league.id)
      .filter((member) => !roundRanking.some((entry) => entry.playerId === member.playerId))
      .map((member) => ({ ...member, status: "waiting" }));
    return {
      number: round.number,
      opensAt: round.opens_at,
      closesAt: round.closes_at,
      status: finished ? "finished" : mine ? "playing" : "new",
      results: finished
        ? submittedGuesses(gameOf(round.id, playerId).id).map((guess) =>
            summarize(league.seconds_per_spot, guess, round.closes_at),
          )
        : [],
      players: [...visible, ...waiting],
    };
  }

  /**
   * Per player, over the closed rounds: average points per spot, best and worst
   * guess, and the longest run of round wins. Players without a guess are left out.
   */
  function statistics(league, closed) {
    const rows = new Map();
    const rowOf = (playerId, name) => {
      if (!rows.has(playerId)) {
        rows.set(playerId, { playerId, name, spots: 0, points: 0, best: null, worst: null, streak: 0, run: 0 });
      }
      return rows.get(playerId);
    };
    // Oldest round first, for the streaks.
    for (const round of [...closed].reverse()) {
      const guesses = db
        .query(
          `SELECT game.player_id AS playerId, player.name, guess.distance_km AS distance, guess.score
           FROM guess JOIN game ON game.id = guess.game_id JOIN player ON player.id = game.player_id
           WHERE game.round_id = ? AND guess.submitted_at IS NOT NULL`,
        )
        .all(round.id);
      for (const { playerId, name, distance, score } of guesses) {
        const row = rowOf(playerId, name);
        row.spots += 1;
        row.points += score;
        // A spot without a pin counts as the worst guess, not as a distance.
        const guess = { distance, score, round: round.number };
        if (distance !== null && (row.best === null || distance < row.best.distance)) row.best = guess;
        if (row.worst === null || (row.worst.distance !== null && (distance === null || distance > row.worst.distance))) {
          row.worst = guess;
        }
      }
      const winners = new Set(round.ranking.filter((entry) => entry.winner).map((entry) => entry.playerId));
      for (const row of rows.values()) {
        row.run = winners.has(row.playerId) ? row.run + 1 : 0;
        row.streak = Math.max(row.streak, row.run);
      }
    }
    return [...rows.values()]
      .map(({ run, points, ...row }) => ({ ...row, average: Math.round(points / row.spots) }))
      .sort((a, b) => b.average - a.average || a.name.localeCompare(b.name));
  }

  /** A closed round, spot by spot: the answer and everyone's pins. */
  function recap(league, number) {
    const round = db.query("SELECT * FROM round WHERE league_id = ? AND number = ?").get(league.id, number);
    if (!round) throw new GameError(404, "Unknown round");
    // Before then the pins would give the spots away.
    if (now() < round.closes_at) throw new GameError(409, "The recap is shown when the round has closed");
    const spots = db.query("SELECT number, candidates FROM spot WHERE round_id = ? ORDER BY number").all(round.id);
    const guesses = db
      .query(
        `SELECT guess.*, game.player_id AS playerId, player.name FROM guess
         JOIN game ON game.id = guess.game_id JOIN player ON player.id = game.player_id
         WHERE game.round_id = ? AND guess.submitted_at IS NOT NULL`,
      )
      .all(round.id);
    return {
      leagueId: league.id,
      leagueName: league.name,
      number: round.number,
      opensAt: round.opens_at,
      spots: spots.map(({ number: spotNumber, candidates }) => {
        const points = JSON.parse(candidates);
        const mine = guesses.filter((guess) => guess.number === spotNumber);
        // Everyone gets the same imagery; spots from before it was stored use the start point.
        const stored = mine.find((guess) => guess.answer_lat !== null);
        const answer = stored
          ? { lat: stored.answer_lat, lng: stored.answer_lng }
          : points[mine[0]?.candidate ?? 0];
        return {
          number: spotNumber,
          answer,
          guesses: mine
            .map((guess) => ({
              playerId: guess.playerId,
              name: guess.name,
              pin: guess.lat === null ? null : { lat: guess.lat, lng: guess.lng },
              distance: guess.distance_km,
              score: guess.score,
            }))
            .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)),
        };
      }),
    };
  }

  function view(actor, league) {
    const rounds = roundsOf(league.id);
    const status = statusOf(rounds);
    const open = openRound(rounds);
    const member = isMember(league.id, actor.id);
    const canManage = actor.admin || league.owner_id === actor.id;
    const closed = rounds
      .filter((round) => round.closes_at <= now())
      .map((round) => ({ id: round.id, number: round.number, opensAt: round.opens_at, ranking: ranking(league, round) }))
      .reverse();
    const table = standings(league.id, closed);
    return {
      id: league.id,
      ...settingsOf(league),
      mapName: mapOf(league.map).name,
      bounds: mapBounds(league.map),
      status,
      owner: league.owner_id ? db.query("SELECT id, name FROM player WHERE id = ?").get(league.owner_id) : null,
      member,
      canManage,
      joinCode: canManage ? league.join_code : null,
      members: membersOf(league.id),
      // A league from before phase 5 can have more rounds than its setting.
      roundCount: rounds.length,
      firstOpensAt: rounds[0]?.opens_at ?? null,
      lastClosesAt: rounds.at(-1)?.closes_at ?? null,
      openRound: open && member ? openRoundView(league, open, actor.id) : null,
      history: closed.map(({ id, ...round }) => round),
      standings: table,
      statistics: statistics(league, closed),
      winner: status === "finished" && table[0]?.points > 0 ? table[0] : null,
    };
  }

  function invitation(actor, code) {
    const league =
      typeof code === "string" ? db.query("SELECT * FROM league WHERE join_code = ?").get(code) : null;
    if (!league) throw new GameError(404, "This join link does not work (anymore)");
    const rounds = roundsOf(league.id);
    const owner = league.owner_id ? db.query("SELECT name FROM player WHERE id = ?").get(league.owner_id) : null;
    return {
      id: league.id,
      ...settingsOf(league),
      mapName: mapOf(league.map).name,
      status: statusOf(rounds),
      owner: owner?.name ?? null,
      firstOpensAt: rounds[0]?.opens_at ?? null,
      member: isMember(league.id, actor.id),
      // Joining is possible until the last round opens.
      open: rounds.length === 0 || now() < rounds.at(-1).opens_at,
    };
  }

  return {
    /** The player's leagues, most relevant first, and whether they can start one. */
    list(playerId, admin = false) {
      const leagues = db
        .query(
          `SELECT league.* FROM league JOIN league_member ON league_id = league.id
           WHERE player_id = ? ORDER BY league.created_at DESC`,
        )
        .all(playerId)
        .map((league) => {
          const rounds = roundsOf(league.id);
          const open = openRound(rounds);
          const game = open && gameOf(open.id, playerId);
          return {
            id: league.id,
            name: league.name,
            mapName: mapOf(league.map).name,
            status: statusOf(rounds),
            owner: league.owner_id === playerId,
            rounds: Math.max(league.rounds, rounds.length),
            openRound: open ? { number: open.number, closesAt: open.closes_at } : null,
            firstOpensAt: rounds[0]?.opens_at ?? null,
            played: game ? submittedGuesses(game.id).length >= league.spots_per_round : false,
          };
        })
        .sort((a, b) => statusOrder[a.status] - statusOrder[b.status]);
      return { leagues, canCreate: !atLeagueLimit({ id: playerId, admin }) };
    },

    /** Every league, for the site admin page. */
    all() {
      return db
        .query(
          `SELECT league.id, league.name, player.name AS owner,
             (SELECT COUNT(*) FROM league_member WHERE league_id = league.id) AS members
           FROM league LEFT JOIN player ON player.id = league.owner_id ORDER BY league.created_at DESC`,
        )
        .all()
        .map((league) => ({ ...league, status: statusOf(roundsOf(league.id)) }));
    },

    create(actor, input) {
      const settings = checkSettings(input);
      return db.transaction(() => {
        if (atLeagueLimit(actor)) {
          throw new GameError(409, "You already run a league. You can start a new one when it has finished.");
        }
        const { id } = db
          .query(
            `INSERT INTO league (name, map, rounds, round_days, spots_per_round, seconds_per_spot,
               moving, panning, zooming, owner_id, join_code, created_at)
             VALUES ($name, $map, $rounds, $roundDays, $spotsPerRound, $secondsPerSpot,
               $moving, $panning, $zooming, $owner, $code, $now)
             RETURNING id`,
          )
          .get({ ...settings, owner: actor.id, code: newCode(), now: now() });
        db.query("INSERT INTO league_member (league_id, player_id, joined_at) VALUES (?, ?, ?)").run(
          id,
          actor.id,
          now(),
        );
        return view(actor, getLeague(id));
      })();
    },

    view: (actor, leagueId) => view(actor, visibleLeague(actor, leagueId)),
    recap: (actor, leagueId, number) => recap(visibleLeague(actor, leagueId), number),

    /** Changes the settings, as long as the league has not started. */
    update(actor, leagueId, input) {
      const league = managedLeague(actor, leagueId);
      if (roundsOf(league.id).length > 0) throw new GameError(409, "Settings cannot change after the start");
      const settings = checkSettings(input, settingsOf(league));
      db.query(
        `UPDATE league SET name = $name, map = $map, rounds = $rounds, round_days = $roundDays,
           spots_per_round = $spotsPerRound, seconds_per_spot = $secondsPerSpot,
           moving = $moving, panning = $panning, zooming = $zooming
         WHERE id = $id`,
      ).run({ ...settings, id: league.id });
      return view(actor, getLeague(league.id));
    },

    /** Plans the rounds, from now or from the next midnight, and draws all their spots. */
    start(actor, leagueId, { from } = {}) {
      const league = managedLeague(actor, leagueId);
      if (from !== "now" && from !== "midnight") throw new GameError(400, "Start now or at midnight");
      return db.transaction(() => {
        if (roundsOf(league.id).length > 0) throw new GameError(409, "This league has already started");
        const used = new Set();
        const insert = db.query(
          "INSERT INTO round (league_id, number, opens_at, closes_at) VALUES (?, ?, ?, ?) RETURNING id",
        );
        for (const round of roundWindows(now(), league.rounds, league.round_days, from)) {
          const { id } = insert.get(league.id, round.number, round.opensAt, round.closesAt);
          drawSpots(league, id, used);
        }
        return view(actor, getLeague(league.id));
      })();
    },

    /** Owners can delete a league that has not started; site admins any league. */
    remove(actor, leagueId) {
      const league = managedLeague(actor, leagueId);
      if (!actor.admin && roundsOf(league.id).length > 0) {
        throw new GameError(409, "A league that has started cannot be deleted");
      }
      db.transaction(() => {
        const rounds = "SELECT id FROM round WHERE league_id = ?";
        const games = `SELECT id FROM game WHERE round_id IN (${rounds})`;
        db.query(`DELETE FROM guess WHERE game_id IN (${games})`).run(league.id);
        db.query(`DELETE FROM game WHERE round_id IN (${rounds})`).run(league.id);
        db.query(`DELETE FROM spot WHERE round_id IN (${rounds})`).run(league.id);
        db.query("DELETE FROM round WHERE league_id = ?").run(league.id);
        db.query("DELETE FROM league_member WHERE league_id = ?").run(league.id);
        db.query("DELETE FROM league WHERE id = ?").run(league.id);
      })();
      return {};
    },

    /** A new join link; the old one stops working. */
    newJoinCode(actor, leagueId) {
      const league = managedLeague(actor, leagueId);
      db.query("UPDATE league SET join_code = ? WHERE id = ?").run(newCode(), league.id);
      return view(actor, getLeague(league.id));
    },

    /** What a join link leads to, before joining. */
    invitation,

    join(actor, code) {
      const found = invitation(actor, code);
      if (!found.member) {
        if (!found.open) throw new GameError(409, "This league can no longer be joined");
        db.query("INSERT INTO league_member (league_id, player_id, joined_at) VALUES (?, ?, ?)").run(
          found.id,
          actor.id,
          now(),
        );
      }
      return { id: found.id };
    },

    /** Removes a member; their games stay in the results. */
    removeMember(actor, leagueId, playerId) {
      const league = managedLeague(actor, leagueId);
      if (playerId === league.owner_id) throw new GameError(400, "The owner cannot be removed");
      const { changes } = db
        .query("DELETE FROM league_member WHERE league_id = ? AND player_id = ?")
        .run(league.id, playerId);
      if (changes === 0) throw new GameError(404, "Not a member of this league");
      return view(actor, getLeague(league.id));
    },

    /**
     * Throws away the open round's spots and games and draws new spots, so
     * everyone can play the round again. Returns how many games were removed.
     */
    restartRound(actor, leagueId) {
      const league = managedLeague(actor, leagueId);
      return db.transaction(() => {
        const round = openRound(roundsOf(league.id));
        if (!round) throw new GameError(409, "No round is open");
        const games = db.query("SELECT COUNT(*) AS n FROM game WHERE round_id = ?").get(round.id).n;
        db.query("DELETE FROM guess WHERE game_id IN (SELECT id FROM game WHERE round_id = ?)").run(round.id);
        db.query("DELETE FROM game WHERE round_id = ?").run(round.id);
        db.query("DELETE FROM spot WHERE round_id = ?").run(round.id);
        drawSpots(league, round.id, usedPlacesOf(league.id));
        return { games };
      })();
    },

    /** Starts the player's game in the open round, or returns the one already started. */
    openGame(actor, leagueId) {
      const league = getLeague(leagueId);
      if (!league || !isMember(league.id, actor.id)) throw new GameError(404, "Unknown league");
      const round = openRound(roundsOf(league.id));
      if (!round) throw new GameError(409, "No round is open");
      db.query(
        `INSERT INTO game (id, round_id, player_id, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (round_id, player_id) DO NOTHING`,
      ).run(crypto.randomUUID(), round.id, actor.id, now());
      return gameOf(round.id, actor.id);
    },

    /** Start points for the spot the player should play now. */
    currentSpot(playerId, gameId) {
      const game = getOpenGame(gameId, playerId);
      const number = nextNumber(gameId);
      return { number, of: game.spots_per_round, candidates: candidatesFor(game, number), total: totalOf(gameId) };
    },

    /** Starts the clock, once the player can see the spot. Repeating it does not reset the clock. */
    /** `answer` is where the Street View imagery was found, near the candidate. */
    startSpot(playerId, gameId, { number, candidate, answer } = {}) {
      const game = getOpenGame(gameId, playerId);
      if (number !== nextNumber(gameId)) throw new GameError(409, "This is not the current spot");
      const candidates = candidatesFor(game, number);
      if (!Number.isInteger(candidate) || !Object.hasOwn(candidates, candidate)) {
        throw new GameError(400, "Invalid start point");
      }
      // Imagery is searched within 1 km of the candidate; anything else is ignored.
      const found = isPoint(answer) && distanceKm(answer, candidates[candidate]) < 2 ? answer : null;
      db.query(
        `INSERT INTO guess (game_id, number, candidate, started_at, answer_lat, answer_lng)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (game_id, number) DO UPDATE SET candidate = excluded.candidate,
           answer_lat = excluded.answer_lat, answer_lng = excluded.answer_lng`,
      ).run(gameId, number, candidate, now(), found?.lat ?? null, found?.lng ?? null);
      if (game.seconds_per_spot === null) return { remainingMs: null };
      const end = deadline(game.seconds_per_spot, getGuess(gameId, number).started_at, game.closes_at);
      return { remainingMs: Math.max(0, end - now()) };
    },

    /** `pin` is null when the time ran out before a pin was placed. */
    submitGuess(playerId, gameId, { number, pin, distance } = {}) {
      const game = getGame(gameId, playerId);
      const limit = game.seconds_per_spot;
      const guess = Number.isInteger(number) ? getGuess(gameId, number) : null;
      if (!guess) throw new GameError(409, "This spot has not started");

      // A repeated request (after a lost connection) gets the stored result; nothing changes.
      if (guess.submitted_at === null) {
        const submittedAt = now();
        // After closing time plus the grace period, the round's result is final.
        if (submittedAt > game.closes_at + GRACE_MS) throw new GameError(410, "This round is closed");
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
          if (submittedAt <= deadline(limit, guess.started_at, game.closes_at) + GRACE_MS) {
            score = scoreFor(distance, mapOf(game.map).scaleKm);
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
        ...summarize(limit, getGuess(gameId, number), game.closes_at),
        total: totalOf(gameId),
        finished: number === game.spots_per_round,
      };
    },
  };
}
