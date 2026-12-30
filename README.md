# mapguesser-league

Location-guessing leagues for friends. Any invited player can start a league:
a few rounds of timed Street View spots, the same for everyone, each round
played once, with a winner per round and final standings.

## Run on your own machine

1. Install [Bun](https://bun.sh), then run `bun install`.
2. In Google Cloud, add `http://localhost:3000/auth/callback` to the OAuth
   client's redirect URIs, and `http://localhost:3000/*` to the Maps key's
   websites.
3. Create a file `.env` in this folder (Git ignores it; Bun reads it):

   ```
   MAPS_API_KEY=...
   GOOGLE_CLIENT_ID=...
   GOOGLE_CLIENT_SECRET=...
   ADMIN_EMAILS=you@gmail.com
   ```

4. Run `bun run dev` and open http://localhost:3000.

`bun run dev` restarts the server when its code changes, and reads the files
in `public/` from disk on every request, so reloading the page shows changes
there. `bun run start` runs it as on the server, with the public files read
in once at start-up.

The local database is `data/league.db`, separate from the server's.

Run `bun test` for the tests.

## Run on a server

The league runs at https://map-league.klaproosnet.nl on an AWS Lightsail
server (Debian, x86_64) as one compiled binary behind Caddy, which handles
HTTPS. Files are in `deploy/`.

- `bun run build` compiles `dist/mapguesser-league`, with the public files
  inside it.
- `deploy/deploy.sh --setup` prepares the server once: Caddy, SQLite, the
  `mapguesser-league` service and a nightly backup timer. Then fill in the
  secrets on the server with `sudoedit /etc/mapguesser-league/env` and
  `sudoedit /etc/mapguesser-league/backup.env`.
- `deploy/deploy.sh` runs the tests, builds and rolls out the committed
  version. It refuses to run with uncommitted changes.

On the server the database is `/var/lib/mapguesser-league/league.db`. Each
night it is copied to the S3 backup bucket, where copies are kept for 30 days.
Logs: `sudo journalctl -u mapguesser-league` (and `-u mapguesser-backup`).

To restore a backup: stop the service, download and unzip the copy, replace
`league.db` (remove `league.db-wal` and `league.db-shm`), and start the
service again.

## Players

Admins are set with `ADMIN_EMAILS` and always have access. They invite and
remove the other players at `/admin`, linked from the home screen. Removing a
player ends their access right away; their past games stay in the standings.
The same page lists every league; site admins can open, manage and delete any
of them.

## Leagues

Any invited player can start a league and own one that has not finished yet;
they can join any number of others. The owner picks the map, the number of
rounds (1–10), how long a round lasts (1–3 days), spots per round, time per
spot, and whether moving, panning and zooming are allowed. Settings can change
until the owner starts the league, either now or at the next midnight (Dutch
time). Started now, every round lasts exactly 24 hours per day from the start;
started at midnight, rounds run from midnight to midnight. Either way the
rounds follow each other. Players join with the league's
join link until the last round opens; only invited players can use it.

Standings count the total points of the closed rounds; round wins break ties.
The owner can make a new join link, remove members (their results stay) and
restart the open round, which throws away its spots and games and draws new
ones.

`ALLOWED_EMAILS`, the former allow list, is still read once: while no players
have been invited yet, its addresses are added. After that it can be removed.

## Google Cloud settings

- Maps key: Maps JavaScript API only, limited to the app's address followed by
  `/*`, with daily quotas and a budget alert.
- OAuth client: type "Web application". The server prints the redirect URI to
  enter when it starts.

Never commit keys, secrets or email addresses to this repository.

## Other settings

| Variable | Use |
| --- | --- |
| `BASE_URL` | Public address of the app, needed anywhere but on your own machine |
| `PORT` | Port to listen on, 3000 by default |
| `HOST` | Address to listen on, all addresses by default |
| `LIVE_FILES` | `1` reads public files from disk on every request (set by `bun run dev`) |
| `DATA_DIR` | Folder for the database, `data` by default |

## Game data

The server keeps players, leagues, their rounds and spots, and guesses in
`data/league.db` (SQLite, not in Git). Delete that file and restart the server
to start over. Places per map are listed in `src/maps.js`.

To change the schema, append a function to `MIGRATIONS` in `src/db.js` that
upgrades the data in place, with a test in `test/db.test.js`. Never edit one
that has been deployed. Before upgrading, the server saves a copy next to the
database, e.g. `league.db.before-v3`.

## Dependency

`openid-client` handles Google sign-in. Everything else is plain Bun and
browser JavaScript.
