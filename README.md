# mapguesser-league

A private daily location-guessing league for friends: five timed Street View
spots per day, the same for everyone, with one attempt, a daily winner and
standings.

## Run in GitHub Codespaces

1. On GitHub, open Settings > Codespaces and add these secrets, with access for
   this repository:

   | Secret | Value |
   | --- | --- |
   | `MAPS_API_KEY` | Google Maps key |
   | `GOOGLE_CLIENT_ID` | OAuth client ID |
   | `GOOGLE_CLIENT_SECRET` | OAuth client secret |
   | `ALLOWED_EMAILS` | Google addresses of the players, separated by commas |

2. Stop and restart the codespace so it picks up new or changed secrets.
3. Install Bun once per codespace: `npm install -g bun`.
4. Run `bun install`, then `bun run start`.
5. Open the address it prints. Keep the port private.

Run `bun test` for the tests.

## Google Cloud settings

- Maps key: Maps JavaScript API only, limited to the app's address followed by
  `/*`, with daily quotas and a budget alert.
- OAuth client: type "Web application". The server prints the redirect URI to
  enter when it starts.

Never commit keys, secrets or email addresses to this repository.

## Other settings

| Variable | Use |
| --- | --- |
| `BASE_URL` | Public address of the app, needed outside Codespaces |
| `PORT` | Port to listen on, 3000 by default |
| `HOST` | Address to listen on, all addresses by default |
| `DATA_DIR` | Folder for the database, `data` by default |

## Game data

The server keeps players, league settings, daily spots and guesses in
`data/league.db` (SQLite, not in Git). Delete that file and restart the server
to start over with the defaults from `src/league.js`. Places per map are listed
in `src/maps.js`.

To change the schema, append a function to `MIGRATIONS` in `src/db.js` that
upgrades the data in place, with a test in `test/db.test.js`. Never edit one
that has been deployed. Before upgrading, the server saves a copy next to the
database, e.g. `league.db.before-v3`.

## Dependency

`openid-client` handles Google sign-in. Everything else is plain Bun and
browser JavaScript.
