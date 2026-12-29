import { GameError } from "./league.js";

const SESSION_MS = 30 * 24 * 3_600_000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const normalize = (email) => email.trim().toLowerCase();
const hash = (token) => new Bun.CryptoHasher("sha256").update(token).digest("hex");

/**
 * Players and their sessions. Only invited email addresses have access: the
 * admins, set on the server, and the members that admins add on the admin page.
 */
export function createPlayers(db, adminEmails, now = Date.now) {
  const admins = new Set(adminEmails.map(normalize).filter(Boolean));
  const isMember = (email) =>
    admins.has(email) || db.query("SELECT 1 FROM member WHERE email = ?").get(email) !== null;

  function checkEmail(value) {
    if (typeof value !== "string") throw new GameError(400, "Enter an email address");
    const email = normalize(value);
    if (email.length > 254 || !EMAIL.test(email)) throw new GameError(400, "Enter a valid email address");
    return email;
  }

  return {
    /** Stores the player and returns a session token, or null if not invited. */
    signIn({ sub, email, email_verified: verified, name }) {
      if (verified !== true || !email || !isMember(normalize(email))) return null;
      const { id } = db
        .query(
          `INSERT INTO player (google_id, email, name) VALUES ($sub, $email, $name)
           ON CONFLICT (google_id) DO UPDATE SET email = excluded.email, name = excluded.name
           RETURNING id`,
        )
        .get({ sub, email: normalize(email), name: name || email.split("@")[0] });

      const token = crypto.getRandomValues(new Uint8Array(32)).toHex();
      db.query("DELETE FROM session WHERE expires_at <= ?").run(now());
      // Only a hash is stored, so a leaked database holds no usable sessions.
      db.query("INSERT INTO session (token_hash, player_id, expires_at) VALUES (?, ?, ?)").run(
        hash(token),
        id,
        now() + SESSION_MS,
      );
      return { token, maxAge: SESSION_MS / 1000 };
    },

    /** The signed-in player, or null. Removing an invitation ends access right away. */
    fromSession(token) {
      if (!token) return null;
      const player = db
        .query(
          `SELECT player.id, player.name, player.email FROM session
           JOIN player ON player.id = session.player_id
           WHERE token_hash = ? AND expires_at > ?`,
        )
        .get(hash(token), now());
      if (!player || !isMember(player.email)) return null;
      return { id: player.id, name: player.name, admin: admins.has(player.email) };
    },

    signOut(token) {
      if (token) db.query("DELETE FROM session WHERE token_hash = ?").run(hash(token));
    },

    /** Everyone with access, admins first, with their name once they have signed in. */
    members() {
      const names = new Map(
        db.query("SELECT email, name FROM player").all().map(({ email, name }) => [email, name]),
      );
      const rows = db.query("SELECT email, added_at AS addedAt FROM member ORDER BY email").all();
      return [
        ...[...admins].sort().map((email) => ({ email, admin: true, addedAt: null })),
        ...rows.filter(({ email }) => !admins.has(email)).map((row) => ({ ...row, admin: false })),
      ].map((member) => ({ ...member, name: names.get(member.email) ?? null }));
    },

    addMember(value) {
      const email = checkEmail(value);
      if (isMember(email)) throw new GameError(409, `${email} is already invited`);
      db.query("INSERT INTO member (email, added_at) VALUES (?, ?)").run(email, now());
    },

    /** Ends access and sessions; the player's past games stay in the standings. */
    removeMember(value) {
      const email = checkEmail(value);
      if (admins.has(email)) throw new GameError(400, "Admins are set on the server and cannot be removed here");
      db.transaction(() => {
        if (db.query("DELETE FROM member WHERE email = ?").run(email).changes === 0) {
          throw new GameError(404, `${email} is not invited`);
        }
        db.query("DELETE FROM session WHERE player_id IN (SELECT id FROM player WHERE email = ?)").run(email);
      })();
    },

    /** Adds the addresses when there are no members yet, so a former allow list moves over once. */
    importMembers(emails) {
      if (db.query("SELECT 1 FROM member LIMIT 1").get()) return 0;
      const valid = emails.map(normalize).filter((email) => EMAIL.test(email) && !admins.has(email));
      const insert = db.query("INSERT OR IGNORE INTO member (email, added_at) VALUES (?, ?)");
      return db.transaction(() => valid.reduce((count, email) => count + insert.run(email, now()).changes, 0))();
    },
  };
}
