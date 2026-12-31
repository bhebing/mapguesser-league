# Phase 5: leagues that players start

Agreed plan, December 2026. Phase 5a is built; 5b and 5c are next.

## Goal

Any invited player can start a league with their own settings and invite
friends to it. A league is a short competition: a fixed number of rounds,
then a final ranking and a winner. The current Friends league becomes the
first, finished league.

## Model

```
League: settings + 1 to 10 rounds, ends with a final ranking and a winner
 └─ Round 1 … N: open for 1, 2 or 3 days; one attempt per player
     └─ Spot 1 … M: a Street View location, with the time limit per spot
```

In the code today a spot is called a "round" and a round a "day". Those are
renamed first, so the code matches the game.

## How a league runs

```
Draft  ──Start──▶  Waiting   ──midnight──▶  Round 1 … Round N  ──after the last round──▶  Finished
(owner sets        (players can             (each 1–3 days, opens and closes             (final standings,
 settings,          still join)              at midnight)                                  winner, history)
 shares link)
```

- **Draft:** the owner chooses the settings and shares the join link.
  Settings can only change in draft; after the start they are fixed, so
  everyone plays under the same rules.
- **Start:** the owner chooses. *Start now*: round 1 opens at once and every
  round lasts exactly 24 hours per day of its length. *Start at midnight*:
  round 1 opens at the next midnight (Europe/Amsterdam) and rounds run from
  midnight to midnight. Either way each round follows the previous one
  directly.
- **Joining:** possible until the last round opens. A missed round scores 0.
- **Finished:** the final standings, the winner and all rounds stay
  viewable.

## Settings

| Setting | Options | Default |
| --- | --- | --- |
| Map | World, Europe, Netherlands (more in 5b) | World |
| Rounds | 1–10 | 5 |
| Round length | 1, 2 or 3 days | 1 day |
| Spots per round | 1–10 | 5 |
| Time per spot | 10–300 seconds, or no limit | 60 |
| Moving | on/off | on |
| Panning | on/off | on |
| Zooming | on/off | on |

The presets Free, No moving and NMPZ (no moving, panning or zooming) set the
three switches at once. Street View has no setting to stop panning, so it is
done with an overlay that blocks the mouse and keyboard. That also stops
moving, so with panning off, moving is off too.

## Rules

- **Standings:** total points over all rounds; round wins break ties.
- **One league per owner:** a player can own one league that is in draft or
  running. After it finishes, or after deleting a draft, they can start a new
  one. Joining other leagues has no limit. Site admins may own any number. This keeps Maps costs in check:
  the most a league can cost is rounds × spots per player, known up front.
- **Access:** a join link only works for players who are already invited to
  the site. The site admin page keeps deciding who can sign in at all.

## Data (migration 4)

- `league` gets: owner, status (draft, running, finished), rounds, round
  length, spots per round, panning, start date, join code, created.
- New table `league_member`: league, player, joined.
- `day`, `round`, `game` and `guess` are already per league and keep their
  data (renamed along with step 1).
- The existing league becomes a league with its days as its rounds and all
  current players as members. It has no owner, because the database does not
  know who the site admin is; site admins manage every league anyway. Its
  status follows from its rounds: it finishes when its last day closes. As
  with every migration, the server saves a copy of the database first.

## Phase 5a: leagues

1. Rename in the code: round → spot, day → round.
2. Migration 4, with tests that upgrade a copy of real data. (Steps 1 and 2
   are one change: renaming the tables is the migration.)
3. Server: create a league, edit a draft, start, delete a draft; join via the
   code; remove members; standings per league. Check the one-league limit and
   every setting on the server.
4. Screens:
   - Home: "My leagues" with each league's status, and "Start a league".
   - League page: current round, standings, earlier rounds.
   - Settings page for the owner: edit the draft, share the join link,
     start.
   - Join page: "Join league X?".
5. Owner tools: "Restart round" per league, which replaces the site-wide
   "Restart today", and removing members. The site admin can see and delete
   any league.
6. Panning off: the overlay, plus the presets.
7. Tests for each part, a browser check at desktop and phone sizes, then
   deploy. Each piece gets its own commit; the live site keeps the current
   version until all of 5a works.

## Phase 5b: maps

- **Regions:** World, the continents and countries, with place lists
  generated from GeoNames (free town data with population). Bigger towns
  come up more often, but not only big cities. Scoring adapts to the map's
  size, as it does now.
- **Famous places:** a curated list of landmarks; a spot starts within 200 m.
- Only maps with enough Street View coverage are offered. This is checked
  once, when the lists are generated.

## Phase 5c: extras

- Round recap: after a round closes, a map per spot with everyone's pins and
  the answer.
- Statistics: streaks, averages, best and worst spots.

## Ideas for later

- Standings by finishing place per round instead of total points.
- Handing a league to another owner, archiving, leaving a league.
- Reminder emails ("you haven't played this round yet").
- Practice mode, with a daily limit because of Maps costs.
- A site-wide cap on games per day.
