import { mkdirSync } from "node:fs";
import { GameError, openLeague } from "./src/league.js";

const API_KEY = Bun.env.MAPS_API_KEY;

if (!API_KEY) {
  console.error("MAPS_API_KEY is not set. See README.md.");
  process.exit(1);
}

const dataDir = Bun.env.DATA_DIR || `${import.meta.dir}/data`;
mkdirSync(dataDir, { recursive: true });
const league = openLeague(`${dataDir}/league.db`);

// Fixed list of public files, so no request can reach anything else on disk.
const FILES = {
  "/": ["index.html", "text/html"],
  "/style.css": ["style.css", "text/css"],
  "/game.js": ["game.js", "text/javascript"],
  "/scoring.js": ["scoring.js", "text/javascript"],
};

function reply(body, type, status = 200) {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": `${type}; charset=utf-8`,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Cache-Control": "no-store",
    },
  });
}

const json = (value, status) => reply(JSON.stringify(value), "application/json", status);

/** Wraps an API action: reads the JSON body and turns errors into responses. */
const api = (action) => async (request) => {
  try {
    let body;
    if (request.method === "POST") {
      // Other sites cannot send this content type without permission.
      if (request.headers.get("Content-Type") !== "application/json") {
        throw new GameError(415, "Expected JSON");
      }
      body = await request.json().catch(() => null);
      if (body === null || typeof body !== "object") throw new GameError(400, "Invalid JSON");
    }
    return json(action(request.params.id, body));
  } catch (error) {
    if (error instanceof GameError) return json({ error: error.message }, error.status);
    console.error(error);
    return json({ error: "Server error" }, 500);
  }
};

const server = Bun.serve({
  port: Number(Bun.env.PORT) || 3000,
  development: false,
  maxRequestBodySize: 10_000,
  routes: {
    "/api/today": { GET: api(() => league.info()) },
    "/api/games": { POST: api(() => league.createGame()) },
    "/api/games/:id/round": { GET: api((id) => league.currentRound(id)) },
    "/api/games/:id/start": { POST: api((id, body) => league.startRound(id, body)) },
    "/api/games/:id/guess": { POST: api((id, body) => league.submitGuess(id, body)) },
  },
  fetch(request) {
    const { pathname } = new URL(request.url);

    if (request.method !== "GET") {
      return reply("Method not allowed", "text/plain", 405);
    }
    // The Maps key is always visible in the browser; restrict it in Google Cloud.
    if (pathname === "/config.js") {
      return reply(`export const apiKey = ${JSON.stringify(API_KEY)};`, "text/javascript");
    }
    if (!Object.hasOwn(FILES, pathname)) {
      return reply("Not found", "text/plain", 404);
    }

    const [file, type] = FILES[pathname];
    return reply(Bun.file(new URL(`./public/${file}`, import.meta.url)), type);
  },
});

console.log(`Listening on port ${server.port}`);
