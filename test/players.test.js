import { expect, test } from "bun:test";
import { openDatabase } from "../src/db.js";
import { createPlayers } from "../src/players.js";

const ANNA = { sub: "1", email: "anna@example.com", email_verified: true, name: "Anna" };
const BEN = { sub: "2", email: "Ben@Example.com", email_verified: true, name: "Ben" };

test("sessions expire, and stop when the invitation is withdrawn", () => {
  let clock = 0;
  const db = openDatabase(":memory:");
  const players = createPlayers(db, ["admin@example.com"], () => clock);
  players.addMember("anna@example.com");
  const { token } = players.signIn(ANNA);
  expect(players.fromSession(token).name).toBe("Anna");
  expect(JSON.stringify(db.query("SELECT * FROM session").all())).not.toContain(token);
  clock = 31 * 24 * 3_600_000;
  expect(players.fromSession(token)).toBeNull();

  const again = players.signIn(ANNA).token;
  players.removeMember("anna@example.com");
  expect(players.fromSession(again)).toBeNull();
  expect(db.query("SELECT COUNT(*) AS n FROM session").get().n).toBe(0);
  expect(players.signIn(ANNA)).toBeNull();
});

test("signing in again keeps the same player", () => {
  const players = createPlayers(openDatabase(":memory:"), ["anna@example.com"]);
  const first = players.fromSession(players.signIn(ANNA).token);
  const second = players.fromSession(players.signIn({ ...ANNA, name: "Anna B" }).token);
  expect(second).toEqual({ id: first.id, name: "Anna B", admin: true });
});

test("admins come from the server settings and cannot be removed", () => {
  const players = createPlayers(openDatabase(":memory:"), [" Anna@example.com "]);
  players.addMember("ben@example.com");
  expect(players.fromSession(players.signIn(ANNA).token).admin).toBe(true);
  expect(players.fromSession(players.signIn(BEN).token).admin).toBe(false);
  expect(() => players.removeMember("anna@example.com")).toThrow("cannot be removed");
  expect(() => players.addMember("anna@example.com")).toThrow("already invited");
});

test("members are listed with their name once they have signed in", () => {
  let clock = 5;
  const players = createPlayers(openDatabase(":memory:"), ["anna@example.com"], () => clock);
  players.addMember(" Ben@Example.com ");
  players.addMember("cas@example.com");
  players.signIn(BEN);
  expect(players.members()).toEqual([
    { email: "anna@example.com", admin: true, addedAt: null, name: null },
    { email: "ben@example.com", admin: false, addedAt: 5, name: "Ben" },
    { email: "cas@example.com", admin: false, addedAt: 5, name: null },
  ]);
});

test("only valid, new addresses can be added, and only invited ones removed", () => {
  const players = createPlayers(openDatabase(":memory:"), []);
  for (const bad of ["", "ben", "ben@example", "b en@example.com", `${"a".repeat(250)}@example.com`, null, 5]) {
    expect(() => players.addMember(bad)).toThrow("email address");
  }
  players.addMember("ben@example.com");
  expect(() => players.addMember("BEN@example.com")).toThrow("already invited");
  expect(() => players.removeMember("cas@example.com")).toThrow("not invited");
});

test("a former allow list is imported once, while there are no members", () => {
  const db = openDatabase(":memory:");
  const players = createPlayers(db, ["anna@example.com"]);
  expect(players.importMembers(["anna@example.com", " Ben@example.com", "nonsense", "cas@example.com"])).toBe(2);
  players.removeMember("cas@example.com");
  expect(players.importMembers(["cas@example.com"])).toBe(0);
  expect(players.members().map((m) => m.email)).toEqual(["anna@example.com", "ben@example.com"]);
});
