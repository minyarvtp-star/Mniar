import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Pool = require("pg").Pool as new (config?: any) => {
  query(query: string, values?: any[]): Promise<{ rows: any[]; rowCount: number | null }>;
  end(): Promise<void>;
};

export type PersistedSession = {
  token: string;
  session: string;
  user: { id: string; firstName: string; username?: string };
  expiresAt: number;
};

export class SessionStore {
  private readonly pool: InstanceType<typeof Pool>;
  private readonly key: Buffer;

  constructor(databaseUrl: string, encryptionKey: string) {
    this.key = /^[a-f0-9]{64}$/i.test(encryptionKey)
      ? Buffer.from(encryptionKey, "hex")
      : Buffer.from(encryptionKey, "base64");
    if (this.key.length !== 32) {
      throw new Error("SESSION_ENCRYPTION_KEY must decode to exactly 32 bytes (64 hex characters or base64).");
    }
    this.pool = new Pool({ connectionString: databaseUrl, max: 5, connectionTimeoutMillis: 10000 });
  }

  async initialize() {
    await this.pool.query("CREATE SCHEMA IF NOT EXISTS munyar_private");
    await this.pool.query("REVOKE ALL ON SCHEMA munyar_private FROM PUBLIC");
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS munyar_private.telegram_sessions (
        token_hash CHAR(64) PRIMARY KEY,
        encrypted_payload TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await this.pool.query("CREATE INDEX IF NOT EXISTS munyar_telegram_sessions_expiry_idx ON munyar_private.telegram_sessions (expires_at)");
    await this.pool.query("DELETE FROM munyar_private.telegram_sessions WHERE expires_at <= NOW()");
  }

  private tokenHash(token: string) {
    return createHash("sha256").update(token).digest("hex");
  }

  private encrypt(value: PersistedSession) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
  }

  private decrypt(value: string): PersistedSession {
    const payload = Buffer.from(value, "base64");
    if (payload.length < 29) throw new Error("Invalid encrypted session payload");
    const iv = payload.subarray(0, 12);
    const tag = payload.subarray(12, 28);
    const decipher = createDecipheriv("aes-256-gcm", this.key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString("utf8");
    return JSON.parse(plain) as PersistedSession;
  }

  async save(value: PersistedSession) {
    await this.pool.query(
      `INSERT INTO munyar_private.telegram_sessions (token_hash, encrypted_payload, expires_at, updated_at)
       VALUES ($1, $2, to_timestamp($3 / 1000.0), NOW())
       ON CONFLICT (token_hash) DO UPDATE SET encrypted_payload = EXCLUDED.encrypted_payload,
       expires_at = EXCLUDED.expires_at, updated_at = NOW()`,
      [this.tokenHash(value.token), this.encrypt(value), value.expiresAt]
    );
  }

  async loadAll(): Promise<PersistedSession[]> {
    const result = await this.pool.query(
      "SELECT encrypted_payload FROM munyar_private.telegram_sessions WHERE expires_at > NOW()"
    );
    const sessions: PersistedSession[] = [];
    for (const row of result.rows) {
      try { sessions.push(this.decrypt(row.encrypted_payload)); }
      catch { /* Corrupt or mismatched-key records are never loaded. */ }
    }
    return sessions;
  }

  async delete(token: string) {
    await this.pool.query("DELETE FROM munyar_private.telegram_sessions WHERE token_hash = $1", [this.tokenHash(token)]);
  }

  async close() {
    await this.pool.end();
  }
}
