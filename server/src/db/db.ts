import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "../config.js";
import type { Permission, Role, User } from "../auth/users.js";

let db: DatabaseSync | null = null;

/** Abre (o crea) la DB del lab. Idempotente. */
export function openDb(path = config.dbPath): DatabaseSync {
  if (db) return db;
  mkdirSync(dirname(path), { recursive: true });
  const created = !existsSync(path);
  db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA journal_mode = WAL");
  migrate(db);
  if (created) {
    try {
      chmodSync(path, 0o600);
    } catch {
      // En algunos FS (p. ej. ciertos volúmenes) chmod puede fallar; no es crítico.
    }
  }
  migrateUsersJson(db);
  return db;
}

export function getDb(): DatabaseSync {
  if (!db) return openDb();
  return db;
}

export function closeDb() {
  db?.close();
  db = null;
}

function migrate(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS users (
      email TEXT PRIMARY KEY COLLATE NOCASE,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
      permissions TEXT NOT NULL DEFAULT '[]',
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL COLLATE NOCASE REFERENCES users(email) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_email ON sessions(email);
    CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      action TEXT NOT NULL,
      email TEXT,
      actor_email TEXT,
      detail TEXT
    );
    CREATE INDEX IF NOT EXISTS audit_at ON audit_events(at DESC);
    CREATE INDEX IF NOT EXISTS audit_action ON audit_events(action);

    CREATE TABLE IF NOT EXISTS lease_sessions (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      name TEXT NOT NULL,
      avd TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      ended_at INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL,
      reason TEXT NOT NULL,
      version_id TEXT
    );
    CREATE INDEX IF NOT EXISTS lease_sessions_ended ON lease_sessions(ended_at DESC);
    CREATE INDEX IF NOT EXISTS lease_sessions_avd ON lease_sessions(avd);
  `);
}

/** Una sola vez: pasa users.json a SQLite y renombra el archivo. */
function migrateUsersJson(database: DatabaseSync) {
  const count = database.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number };
  if (count.n > 0) return;
  const file = config.usersFile;
  if (!existsSync(file)) return;

  let list: User[];
  try {
    list = JSON.parse(readFileSync(file, "utf8")) as User[];
  } catch {
    return;
  }
  if (!Array.isArray(list) || list.length === 0) return;

  const insert = database.prepare(
    `INSERT INTO users (email, name, role, permissions, password_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  database.exec("BEGIN");
  try {
    for (const u of list) {
      insert.run(
        u.email.trim().toLowerCase(),
        u.name,
        u.role,
        JSON.stringify(u.permissions ?? []),
        u.passwordHash,
        u.createdAt,
      );
    }
    database.exec("COMMIT");
  } catch (err) {
    database.exec("ROLLBACK");
    throw err;
  }

  try {
    renameSync(file, `${file}.migrated`);
  } catch {
    // Si no se puede renombrar, igual ya están en la DB.
  }
}

export function rowToUser(row: {
  email: string;
  name: string;
  role: string;
  permissions: string;
  password_hash: string;
  created_at: string;
}): User {
  let permissions: Permission[] = [];
  try {
    const parsed = JSON.parse(row.permissions) as unknown;
    if (Array.isArray(parsed)) permissions = parsed.filter((p): p is Permission => typeof p === "string");
  } catch {
    permissions = [];
  }
  return {
    email: row.email,
    name: row.name,
    role: row.role as Role,
    permissions,
    passwordHash: row.password_hash,
    createdAt: row.created_at,
  };
}
