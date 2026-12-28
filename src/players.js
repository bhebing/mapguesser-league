const SESSION_MS = 30 * 24 * 3_600_000;

const normalize = (email) => email.trim().toLowerCase();
const hash = (token) => new Bun.CryptoHasher("sha256").update(token).digest("hex");

/** Players and their sessions. Only invited email addresses have access. */
export function createPlayers(db, allowedEmails, now = Date.now) {
  const allowed = new Set(allowedEmails.map(normalize).filter(Boolean));

  return {
    /** Stores the player and returns a session token, or null if not invited. */
    signIn({ sub, email, email_verified: verified, name }) {
      if (verified !== true || !email || !allowed.has(normalize(email))) return null;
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
      return player && allowed.has(player.email) ? { id: player.id, name: player.name } : null;
    },

    signOut(token) {
      if (token) db.query("DELETE FROM session WHERE token_hash = ?").run(hash(token));
    },
  };
}
