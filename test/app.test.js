import { afterAll, beforeAll, expect, test } from "bun:test";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db.js";
import { createLeague } from "../src/league.js";
import { createPlayers } from "../src/players.js";
import { startIdentityProvider } from "./helpers.js";

const ANNA = { sub: "1", email: "Anna@example.com", name: "Anna" };
const user = { current: ANNA };
const handler = { fetch: () => new Response() };
let provider, server, base, players;

beforeAll(async () => {
  provider = await startIdentityProvider(user);
  // Started first, because the app needs to know its own address.
  server = Bun.serve({ port: 0, ...handler });
  base = `http://localhost:${server.port}`;
  const db = openDatabase(":memory:");
  players = createPlayers(db, [" anna@example.com "]);
  players.addMember("ben@example.com");
  server.reload(
    createApp({
      league: createLeague(db),
      players,
      auth: provider.authFor(base),
      mapsKey: "maps-key",
      baseUrl: base,
    }),
  );
});
afterAll(() => {
  server.stop(true);
  provider.stop();
});

const visit = (url, cookie = "") => fetch(url, { redirect: "manual", headers: { Cookie: cookie } });
const cookieFrom = (response, name) =>
  response.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(";")[0];

async function signIn(as) {
  user.current = as;
  const start = await visit(`${base}/auth/login`);
  const back = await visit(start.headers.get("Location"));
  const done = await visit(back.headers.get("Location"), cookieFrom(start, "login"));
  return { response: done, cookie: cookieFrom(done, "session"), callback: back.headers.get("Location"), start };
}

const post = (path, cookie, body = {}, type = "application/json") =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": type },
    body: JSON.stringify(body),
  });

test("an invited player can sign in, play and sign out", async () => {
  const { response, cookie } = await signIn(ANNA);
  expect(response.headers.get("Location")).toBe("/");
  expect(response.headers.getSetCookie().find((c) => c.startsWith("session="))).toMatch(/HttpOnly/i);

  const home = await (await visit(`${base}/api/home`, cookie)).json();
  expect(home).toMatchObject({ player: { name: "Anna" }, mapsKey: "maps-key", status: "new" });
  expect((await post("/api/games", cookie)).status).toBe(200);

  expect((await post("/api/logout", cookie)).status).toBe(200);
  expect((await visit(`${base}/api/home`, cookie)).status).toBe(401);
});

test("nothing is available without a session", async () => {
  for (const cookie of ["", "session=", "session=abc"]) {
    const home = await visit(`${base}/api/home`, cookie);
    expect(home.status).toBe(401);
    expect(await home.text()).not.toContain("maps-key");
    expect((await post("/api/games", cookie)).status).toBe(401);
  }
});

test("uninvited and unverified accounts are refused", async () => {
  for (const stranger of [
    { sub: "9", email: "eve@example.com", name: "Eve" },
    { sub: "9", email: "anna@example.com", name: "Eve", email_verified: false },
    { sub: "9", name: "Eve" },
  ]) {
    const { response, cookie } = await signIn(stranger);
    expect(response.headers.get("Location")).toBe("/?error=not-invited");
    expect(cookie).toBeUndefined();
  }
});

test("a sign-in return is only accepted from the browser that started it, once", async () => {
  user.current = ANNA;
  const start = await visit(`${base}/auth/login`);
  const back = (await visit(start.headers.get("Location"))).headers.get("Location");
  const other = await visit(`${base}/auth/login`);
  for (const cookie of ["", "login=nonsense", cookieFrom(other, "login")]) {
    expect((await visit(back, cookie)).headers.get("Location")).toBe("/?error=failed");
  }
  expect((await visit(back, cookieFrom(start, "login"))).headers.get("Location")).toBe("/");
  expect((await visit(back, cookieFrom(start, "login"))).headers.get("Location")).toBe("/?error=failed");
});

test("a player cannot reach another player's game", async () => {
  const anna = (await signIn(ANNA)).cookie;
  const ben = (await signIn({ sub: "2", email: "ben@example.com", name: "Ben" })).cookie;
  const { id } = await (await post("/api/games", anna)).json();
  expect((await visit(`${base}/api/games/${id}/round`, anna)).status).toBe(200);
  expect((await visit(`${base}/api/games/${id}/round`, ben)).status).toBe(404);
  expect((await post(`/api/games/${id}/guess`, ben, { number: 1, pin: null })).status).toBe(404);
});

test("requests from other sites and for other files are refused", async () => {
  const { cookie } = await signIn(ANNA);
  expect((await post("/api/logout", cookie, {}, "text/plain")).status).toBe(415);
  expect((await visit(`${base}/api/home`, cookie)).status).toBe(200);
  expect((await visit(`${base}/src/db.js`, cookie)).status).toBe(404);
});

const BEN = { sub: "2", email: "ben@example.com", name: "Ben" };
const CAS = { sub: "3", email: "cas@example.com", name: "Cas" };

test("an admin can invite and remove players", async () => {
  const anna = (await signIn(ANNA)).cookie;
  expect((await (await visit(`${base}/api/home`, anna)).json()).player.admin).toBe(true);
  expect((await visit(`${base}/admin`)).status).toBe(200);

  expect((await signIn(CAS)).response.headers.get("Location")).toBe("/?error=not-invited");
  const added = await post("/api/members", anna, { email: "Cas@example.com" });
  expect((await added.json()).members.map((m) => m.email)).toContain("cas@example.com");
  const cas = (await signIn(CAS)).cookie;
  expect((await visit(`${base}/api/home`, cas)).status).toBe(200);

  expect((await post("/api/members", anna, { email: "cas@example.com" })).status).toBe(409);
  expect((await post("/api/members", anna, { email: "nonsense" })).status).toBe(400);
  expect((await post("/api/members/remove", anna, { email: "anna@example.com" })).status).toBe(400);

  const removed = await post("/api/members/remove", anna, { email: "cas@example.com" });
  expect((await removed.json()).members.map((m) => m.email)).not.toContain("cas@example.com");
  expect((await visit(`${base}/api/home`, cas)).status).toBe(401);
});

test("only admins can see or change the players", async () => {
  const ben = (await signIn(BEN)).cookie;
  expect((await (await visit(`${base}/api/home`, ben)).json()).player.admin).toBe(false);
  for (const cookie of [ben, "", "session=abc"]) {
    const status = cookie === ben ? 403 : 401;
    expect((await visit(`${base}/api/members`, cookie)).status).toBe(status);
    expect((await post("/api/members", cookie, { email: "eve@example.com" })).status).toBe(status);
    expect((await post("/api/members/remove", cookie, { email: "ben@example.com" })).status).toBe(status);
    expect((await post("/api/today/restart", cookie)).status).toBe(status);
  }
  expect(players.members().map((m) => m.email)).toEqual(["anna@example.com", "ben@example.com"]);
  const anna = (await signIn(ANNA)).cookie;
  expect((await post("/api/members", anna, {}, "text/plain")).status).toBe(415);
});

test("an admin can restart today, after which an old game is gone", async () => {
  const anna = (await signIn(ANNA)).cookie;
  const ben = (await signIn(BEN)).cookie;
  const { id } = await (await post("/api/games", ben)).json();
  const restart = await post("/api/today/restart", anna);
  expect(restart.status).toBe(200);
  expect((await restart.json()).games).toBeGreaterThanOrEqual(1);
  expect((await visit(`${base}/api/games/${id}/round`, ben)).status).toBe(404);
  expect((await (await visit(`${base}/api/home`, ben)).json()).status).toBe("new");
});
