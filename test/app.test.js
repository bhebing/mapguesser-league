import { afterAll, beforeAll, expect, test } from "bun:test";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db.js";
import { createLeagues } from "../src/league.js";
import { createPlayers } from "../src/players.js";
import { startIdentityProvider } from "./helpers.js";

const ANNA = { sub: "1", email: "Anna@example.com", name: "Anna" };
const user = { current: ANNA };
const handler = { fetch: () => new Response() };
let provider, server, base, players, friendsId;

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
      leagues: createLeagues(db),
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

/** Anna's league with Ben in it, started; created once. */
async function friendsLeague() {
  if (friendsId) return friendsId;
  const anna = (await signIn(ANNA)).cookie;
  const ben = (await signIn({ sub: "2", email: "ben@example.com", name: "Ben" })).cookie;
  const { id, joinCode } = await (await post("/api/leagues", anna, { name: "Friends" })).json();
  await post(`/api/join/${joinCode}`, ben);
  await post(`/api/leagues/${id}/start`, anna, { from: "now" });
  friendsId = id;
  return id;
}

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
  expect(home).toMatchObject({ player: { name: "Anna" }, mapsKey: "maps-key", leagues: [] });
  const id = await friendsLeague();
  expect((await post(`/api/leagues/${id}/games`, cookie)).status).toBe(200);

  expect((await post("/api/logout", cookie)).status).toBe(200);
  expect((await visit(`${base}/api/home`, cookie)).status).toBe(401);
});

test("nothing is available without a session", async () => {
  for (const cookie of ["", "session=", "session=abc"]) {
    const home = await visit(`${base}/api/home`, cookie);
    expect(home.status).toBe(401);
    expect(await home.text()).not.toContain("maps-key");
    expect((await post("/api/leagues", cookie, { name: "X" })).status).toBe(401);
    expect((await visit(`${base}/api/leagues/1`, cookie)).status).toBe(401);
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
  const { id } = await (await post(`/api/leagues/${await friendsLeague()}/games`, anna)).json();
  expect((await visit(`${base}/api/games/${id}/spot`, anna)).status).toBe(200);
  expect((await visit(`${base}/api/games/${id}/spot`, ben)).status).toBe(404);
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
    expect((await visit(`${base}/api/admin/leagues`, cookie)).status).toBe(status);
  }
  expect(players.members().map((m) => m.email)).toEqual(["anna@example.com", "ben@example.com"]);
  const anna = (await signIn(ANNA)).cookie;
  expect((await post("/api/members", anna, {}, "text/plain")).status).toBe(415);
});

test("an owner can restart the open round, after which an old game is gone", async () => {
  const id = await friendsLeague();
  const anna = (await signIn(ANNA)).cookie;
  const ben = (await signIn(BEN)).cookie;
  const game = await (await post(`/api/leagues/${id}/games`, ben)).json();
  expect((await post(`/api/leagues/${id}/restart`, ben)).status).toBe(403);
  const restart = await post(`/api/leagues/${id}/restart`, anna);
  expect(restart.status).toBe(200);
  expect((await restart.json()).games).toBeGreaterThanOrEqual(1);
  expect((await visit(`${base}/api/games/${game.id}/spot`, ben)).status).toBe(404);
  const view = await (await visit(`${base}/api/leagues/${id}`, ben)).json();
  expect(view.openRound.status).toBe("new");
});

test("leagues are created, joined and managed through the API", async () => {
  const id = await friendsLeague();
  const anna = (await signIn(ANNA)).cookie;
  const ben = (await signIn(BEN)).cookie;
  await post("/api/members", anna, { email: "cas@example.com" });
  const casCookie = (await signIn(CAS)).cookie;

  // Anna is a site admin, so she may run more than one league.
  expect((await post("/api/leagues", anna, { name: "Another" })).status).toBe(200);
  expect((await post("/api/leagues", ben, { name: "" })).status).toBe(400);
  expect((await post("/api/leagues", ben, { name: "Ben's", rounds: 99 })).status).toBe(400);
  const draft = await (await post("/api/leagues", ben, { name: "Ben's", rounds: 2 })).json();
  expect(draft).toMatchObject({ name: "Ben's", rounds: 2, status: "draft", canManage: true });
  expect((await post("/api/leagues", ben, { name: "Ben's second" })).status).toBe(409);
  expect((await (await visit(`${base}/api/home`, ben)).json()).canCreate).toBe(false);
  expect((await post(`/api/leagues/${draft.id}`, ben, { spotsPerRound: 3 })).status).toBe(200);
  // Site admins can manage any league.
  expect((await post(`/api/leagues/${draft.id}`, anna, { spotsPerRound: 4 })).status).toBe(200);

  for (const path of [`/api/leagues/${draft.id}`, "/api/leagues/abc", "/api/leagues/0", "/api/leagues/99999"]) {
    expect((await visit(`${base}${path}`, casCookie)).status).toBe(404);
  }
  expect((await visit(`${base}/api/join/NOPE`, casCookie)).status).toBe(404);
  const invitation = await (await visit(`${base}/api/join/${draft.joinCode}`, casCookie)).json();
  expect(invitation).toMatchObject({ name: "Ben's", owner: "Ben", member: false, open: true });
  expect(await (await post(`/api/join/${draft.joinCode}`, casCookie)).json()).toEqual({ id: draft.id });
  expect((await visit(`${base}/api/leagues/${draft.id}`, casCookie)).status).toBe(200);
  expect((await post(`/api/leagues/${draft.id}`, casCookie, { spotsPerRound: 2 })).status).toBe(403);
  expect((await post(`/api/leagues/${draft.id}/start`, casCookie)).status).toBe(403);

  const home = await (await visit(`${base}/api/home`, casCookie)).json();
  expect(home.leagues.map((league) => league.name)).toContain("Ben's");
  expect(home.canCreate).toBe(true);

  const casId = home.player.id;
  const removed = await post(`/api/leagues/${draft.id}/members/remove`, ben, { playerId: casId });
  expect((await removed.json()).members.map((m) => m.name)).toEqual(["Ben"]);
  expect((await post(`/api/leagues/${draft.id}/start`, ben, { from: "soon" })).status).toBe(400);
  const started = await (await post(`/api/leagues/${draft.id}/start`, ben, { from: "now" })).json();
  expect(started.status).toBe("running");
  expect((await post(`/api/leagues/${draft.id}/delete`, ben)).status).toBe(409);
  const all = await (await visit(`${base}/api/admin/leagues`, anna)).json();
  expect(all.leagues.map((league) => league.name).sort()).toEqual(["Another", "Ben's", "Friends"]);
  expect((await post(`/api/leagues/${draft.id}/delete`, anna)).status).toBe(200);
  expect((await visit(`${base}/api/leagues/${id}`, anna)).status).toBe(200);
});

test("with live files, public files are read from disk on each request", async () => {
  const live = Bun.serve({ port: 0, ...createApp({ players, leagues: null, auth: null, mapsKey: "", baseUrl: base, liveFiles: true }) });
  const css = await fetch(`http://localhost:${live.port}/style.css`);
  expect(css.headers.get("Content-Type")).toBe("text/css; charset=utf-8");
  expect(await css.text()).toBe(await Bun.file(new URL("../public/style.css", import.meta.url)).text());
  expect((await fetch(`http://localhost:${live.port}/src/app.js`)).status).toBe(404);
  live.stop(true);
});

test("the recap of a round waits until it has closed", async () => {
  const id = await friendsLeague();
  const anna = (await signIn(ANNA)).cookie;
  const recap = await visit(`${base}/api/leagues/${id}/rounds/1`, anna);
  expect(recap.status).toBe(409);
  expect((await visit(`${base}/api/leagues/${id}/rounds/x`, anna)).status).toBe(404);
  expect((await visit(`${base}/api/leagues/${id}/rounds/1`)).status).toBe(401);
});
