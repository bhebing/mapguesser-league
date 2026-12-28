import { expect, test } from "bun:test";
import { openDatabase } from "../src/db.js";
import { createPlayers } from "../src/players.js";

const ANNA = { sub: "1", email: "anna@example.com", email_verified: true, name: "Anna" };

test("sessions expire, and stop when the invitation is withdrawn", () => {
  let clock = 0;
  const db = openDatabase(":memory:");
  const players = createPlayers(db, ["anna@example.com"], () => clock);
  const { token } = players.signIn(ANNA);
  expect(players.fromSession(token).name).toBe("Anna");
  expect(createPlayers(db, ["ben@example.com"], () => clock).fromSession(token)).toBeNull();
  expect(JSON.stringify(db.query("SELECT * FROM session").all())).not.toContain(token);
  clock = 31 * 24 * 3_600_000;
  expect(players.fromSession(token)).toBeNull();
});

test("signing in again keeps the same player", () => {
  const players = createPlayers(openDatabase(":memory:"), ["anna@example.com"]);
  const first = players.fromSession(players.signIn(ANNA).token);
  const second = players.fromSession(players.signIn({ ...ANNA, name: "Anna B" }).token);
  expect(second).toEqual({ id: first.id, name: "Anna B" });
});
