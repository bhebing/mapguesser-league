# mapguesser-league

A private daily location-guessing league for friends. Current state: phase 2
(five timed spots per day, the same for everyone, without player accounts yet).

## Run in GitHub Codespaces

1. On GitHub, open Settings > Codespaces > New secret. Name it `MAPS_API_KEY`,
   paste the Google Maps key and give this repository access.
2. Stop and restart the codespace so it picks up the secret.
3. Install Bun once per codespace: `npm install -g bun`.
4. Run `bun run start`.
5. Open port 3000 from the pop-up or the Ports tab. Keep the port private.

The runtime is [Bun](https://bun.sh); the app uses no packages. Run `bun test`
for the scoring tests.

## Google Cloud key settings

- API restriction: Maps JavaScript API only.
- Website restriction: the address of your forwarded port, followed by `/*`.
- Set daily quotas and a budget alert.

Never commit the key to this repository.

## Game data

The server keeps the league settings, daily spots and guesses in `data/league.db`
(SQLite, not in Git). Delete that file and restart the server to start over with
the defaults from `src/league.js`. Places per map are listed in `src/maps.js`.
