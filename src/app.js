import { GameError } from "./league.js";
import { publicFile } from "./embed.js" with { type: "macro" };

const LOGIN_SECONDS = 600;

// Fixed list of public files, read in at build time, so no request reaches the disk.
const FILES = {
  "/": [publicFile("index.html"), "text/html"],
  "/admin": [publicFile("admin.html"), "text/html"],
  "/admin.js": [publicFile("admin.js"), "text/javascript"],
  "/style.css": [publicFile("style.css"), "text/css"],
  "/game.js": [publicFile("game.js"), "text/javascript"],
  "/scoring.js": [publicFile("scoring.js"), "text/javascript"],
};

const HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Content-Security-Policy": "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
  "Cache-Control": "no-store",
};

const reply = (body, type, status = 200) =>
  new Response(body, { status, headers: { ...HEADERS, "Content-Type": `${type}; charset=utf-8` } });
const json = (value, status) => reply(JSON.stringify(value), "application/json", status);
const redirect = (location) =>
  new Response(null, { status: 302, headers: { ...HEADERS, Location: location } });

/** Request handling, as options for Bun.serve. */
export function createApp({ league, players, auth, mapsKey, baseUrl }) {
  const secure = baseUrl.startsWith("https:");
  // The __Host- prefix makes browsers refuse a cookie set by another subdomain.
  const prefix = secure ? "__Host-" : "";
  const SESSION = `${prefix}session`;
  const LOGIN = `${prefix}login`;

  const setCookie = (request, name, value, maxAge) =>
    request.cookies.set(name, value, { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge });
  const clearCookie = (request, name) => setCookie(request, name, "", 0);

  /** Wraps an API action: checks the session, reads JSON and turns errors into responses. */
  const api = (action) => async (request) => {
    try {
      const player = players.fromSession(request.cookies.get(SESSION));
      if (!player) throw new GameError(401, "Not signed in");
      let body;
      if (request.method === "POST") {
        // Other sites cannot send this content type without permission.
        if (request.headers.get("Content-Type") !== "application/json") {
          throw new GameError(415, "Expected JSON");
        }
        body = await request.json().catch(() => null);
        if (body === null || typeof body !== "object") throw new GameError(400, "Invalid JSON");
      }
      return json(action({ player, id: request.params.id, body, request }));
    } catch (error) {
      if (error instanceof GameError) return json({ error: error.message }, error.status);
      console.error(error);
      return json({ error: "Server error" }, 500);
    }
  };

  /** Like api, for admins only. */
  const admin = (action) =>
    api((input) => {
      if (!input.player.admin) throw new GameError(403, "Admins only");
      return action(input);
    });

  async function login(request) {
    try {
      const { url, checks } = await auth.start();
      setCookie(request, LOGIN, JSON.stringify(checks), LOGIN_SECONDS);
      return redirect(url);
    } catch (error) {
      console.error("Sign-in could not start:", error);
      return redirect("/?error=failed");
    }
  }

  async function callback(request) {
    try {
      const checks = JSON.parse(request.cookies.get(LOGIN) || "{}");
      clearCookie(request, LOGIN);
      const session = players.signIn(await auth.finish(new URL(request.url).search, checks));
      if (!session) return redirect("/?error=not-invited");
      setCookie(request, SESSION, session.token, session.maxAge);
      return redirect("/");
    } catch (error) {
      console.error("Sign-in failed:", error.code ?? "", error.message);
      return redirect("/?error=failed");
    }
  }

  return {
    development: false,
    maxRequestBodySize: 10_000,
    routes: {
      "/auth/login": { GET: login },
      "/auth/callback": { GET: callback },
      "/api/logout": {
        POST: api(({ request }) => {
          players.signOut(request.cookies.get(SESSION));
          clearCookie(request, SESSION);
          return {};
        }),
      },
      "/api/home": {
        // The Maps key is visible in the browser anyway; restrict it in Google Cloud.
        GET: api(({ player }) => ({ player, mapsKey, ...league.home(player.id) })),
      },
      "/api/members": {
        GET: admin(() => ({ members: players.members() })),
        POST: admin(({ body }) => {
          players.addMember(body.email);
          return { members: players.members() };
        }),
      },
      "/api/members/remove": {
        POST: admin(({ body }) => {
          players.removeMember(body.email);
          return { members: players.members() };
        }),
      },
      "/api/today/restart": { POST: admin(() => league.restartToday()) },
      "/api/games": { POST: api(({ player }) => league.openGame(player.id)) },
      "/api/games/:id/round": { GET: api(({ player, id }) => league.currentRound(player.id, id)) },
      "/api/games/:id/start": {
        POST: api(({ player, id, body }) => league.startRound(player.id, id, body)),
      },
      "/api/games/:id/guess": {
        POST: api(({ player, id, body }) => league.submitGuess(player.id, id, body)),
      },
    },
    fetch(request) {
      const { pathname } = new URL(request.url);
      if (request.method !== "GET") return reply("Method not allowed", "text/plain", 405);
      if (!Object.hasOwn(FILES, pathname)) return reply("Not found", "text/plain", 404);
      const [text, type] = FILES[pathname];
      return reply(text, type);
    },
  };
}
