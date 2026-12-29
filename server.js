import { mkdirSync } from "node:fs";
import { createApp } from "./src/app.js";
import { createAuth } from "./src/auth.js";
import { openDatabase } from "./src/db.js";
import { createLeague } from "./src/league.js";
import { createPlayers } from "./src/players.js";

const REQUIRED = ["MAPS_API_KEY", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "ADMIN_EMAILS"];
const missing = REQUIRED.filter((name) => !Bun.env[name]?.trim());
if (missing.length > 0) {
  console.error(`Not set: ${missing.join(", ")}. See README.md.`);
  process.exit(1);
}

const port = Number(Bun.env.PORT) || 3000;

/** The address players use. Codespaces provides its own; elsewhere set BASE_URL. */
function publicUrl() {
  const { BASE_URL, CODESPACE_NAME, GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: domain } = Bun.env;
  if (BASE_URL) return new URL(BASE_URL).origin;
  if (CODESPACE_NAME && domain) return `https://${CODESPACE_NAME}-${port}.${domain}`;
  return `http://localhost:${port}`;
}

const baseUrl = publicUrl();
const redirectUri = `${baseUrl}/auth/callback`;
// Relative to the working directory, since a compiled binary has no source folder.
const dataDir = Bun.env.DATA_DIR || "data";
mkdirSync(dataDir, { recursive: true });
const db = openDatabase(`${dataDir}/league.db`);
const players = createPlayers(db, Bun.env.ADMIN_EMAILS.split(","));
if (Bun.env.ALLOWED_EMAILS) {
  const count = players.importMembers(Bun.env.ALLOWED_EMAILS.split(","));
  if (count > 0) console.log(`Imported ${count} players from ALLOWED_EMAILS; that setting can now be removed.`);
}

Bun.serve({
  port,
  hostname: Bun.env.HOST || "0.0.0.0",
  ...createApp({
    league: createLeague(db),
    players,
    auth: createAuth({
      clientId: Bun.env.GOOGLE_CLIENT_ID.trim(),
      clientSecret: Bun.env.GOOGLE_CLIENT_SECRET.trim(),
      redirectUri,
    }),
    mapsKey: Bun.env.MAPS_API_KEY.trim(),
    baseUrl,
  }),
});

console.log(`Open ${baseUrl}`);
console.log(`Google redirect URI: ${redirectUri}`);
