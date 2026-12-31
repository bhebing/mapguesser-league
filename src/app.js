import { GameError, MAP_CHOICES } from "./league.js";
import { publicFile } from "./embed.js" with { type: "macro" };

const LOGIN_SECONDS = 600;

// Fixed list of public files, read in at build time, so no request reaches the disk.
const FILES = {
  "/": ["index.html", "text/html", publicFile("index.html")],
  "/admin": ["admin.html", "text/html", publicFile("admin.html")],
  "/admin.js": ["admin.js", "text/javascript", publicFile("admin.js")],
  "/style.css": ["style.css", "text/css", publicFile("style.css")],
  "/main.js": ["main.js", "text/javascript", publicFile("main.js")],
  "/play.js": ["play.js", "text/javascript", publicFile("play.js")],
  "/ui.js": ["ui.js", "text/javascript", publicFile("ui.js")],
  "/scoring.js": ["scoring.js", "text/javascript", publicFile("scoring.js")],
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

/** League ids in paths are whole numbers; anything else matches no league. */
const leagueId = ({ id }) => (/^[1-9][0-9]{0,9}$/.test(id) ? Number(id) : null);

/**
 * Request handling, as options for Bun.serve. With `liveFiles`, public files
 * are read from disk on every request, so changes show after a reload.
 */
export function createApp({ leagues, players, auth, mapsKey, baseUrl, liveFiles = false }) {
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
      return json(action({ player, params: request.params, body, request }));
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
        GET: api(({ player }) => ({ player, mapsKey, maps: MAP_CHOICES, ...leagues.list(player.id, player.admin) })),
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
      "/api/admin/leagues": { GET: admin(() => ({ leagues: leagues.all() })) },

      "/api/leagues": { POST: api(({ player, body }) => leagues.create(player, body)) },
      "/api/leagues/:id": {
        GET: api(({ player, params }) => leagues.view(player, leagueId(params))),
        POST: api(({ player, params, body }) => leagues.update(player, leagueId(params), body)),
      },
      "/api/leagues/:id/start": {
        POST: api(({ player, params, body }) => leagues.start(player, leagueId(params), body)),
      },
      "/api/leagues/:id/delete": { POST: api(({ player, params }) => leagues.remove(player, leagueId(params))) },
      "/api/leagues/:id/code": {
        POST: api(({ player, params }) => leagues.newJoinCode(player, leagueId(params))),
      },
      "/api/leagues/:id/members/remove": {
        POST: api(({ player, params, body }) => leagues.removeMember(player, leagueId(params), body.playerId)),
      },
      "/api/leagues/:id/restart": {
        POST: api(({ player, params }) => leagues.restartRound(player, leagueId(params))),
      },
      "/api/leagues/:id/rounds/:number": {
        GET: api(({ player, params }) =>
          leagues.recap(player, leagueId(params), leagueId({ id: params.number })),
        ),
      },
      "/api/leagues/:id/games": { POST: api(({ player, params }) => leagues.openGame(player, leagueId(params))) },
      "/api/join/:code": {
        GET: api(({ player, params }) => leagues.invitation(player, params.code)),
        POST: api(({ player, params }) => leagues.join(player, params.code)),
      },

      "/api/games/:id/spot": { GET: api(({ player, params }) => leagues.currentSpot(player.id, params.id)) },
      "/api/games/:id/start": {
        POST: api(({ player, params, body }) => leagues.startSpot(player.id, params.id, body)),
      },
      "/api/games/:id/guess": {
        POST: api(({ player, params, body }) => leagues.submitGuess(player.id, params.id, body)),
      },
    },
    fetch(request) {
      const { pathname } = new URL(request.url);
      if (request.method !== "GET") return reply("Method not allowed", "text/plain", 405);
      if (!Object.hasOwn(FILES, pathname)) return reply("Not found", "text/plain", 404);
      const [name, type, text] = FILES[pathname];
      return reply(liveFiles ? Bun.file(new URL(`../public/${name}`, import.meta.url)) : text, type);
    },
  };
}
