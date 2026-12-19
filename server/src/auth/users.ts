import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { getDb, openDb, rowToUser } from "../db/db.js";

const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

export type Role = "admin" | "user";

/** Permisos que se le pueden dar a un user. Un admin los tiene todos. */
export const PERMISSIONS = {
  "versions.switch": "Cambiar versión",
  "versions.manage": "Administrar versiones",
} as const;

export type Permission = keyof typeof PERMISSIONS;

export const isPermission = (value: string): value is Permission => Object.hasOwn(PERMISSIONS, value);

/** ¿Puede hacer esto? Los admin pueden todo. */
export const can = (user: Pick<User, "role" | "permissions">, permission: Permission) =>
  user.role === "admin" || (user.permissions ?? []).includes(permission);

export interface User {
  email: string;
  name: string;
  role: Role;
  /** Permisos extra (solo aplica a role "user"). */
  permissions?: Permission[];
  /** `scrypt$<salt hex>$<hash hex>` */
  passwordHash: string;
  createdAt: string;
}

export type PublicUser = Omit<User, "passwordHash">;

export const toPublic = ({ passwordHash: _omit, ...rest }: User): PublicUser => rest;

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

/** Contraseña al azar para dar de alta desde el admin (sin caracteres que se confunden: 0/O, 1/l/I). */
export function generatePassword(length = 16): string {
  const alphabet = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const out: string[] = [];
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) {
      // Descarta los valores que sesgarían la distribución.
      if (b < 256 - (256 % alphabet.length) && out.length < length) out.push(alphabet[b % alphabet.length]!);
    }
  }
  return out.join("");
}

const KEY_LENGTH = 64;
export const MIN_PASSWORD_LENGTH = 10;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, KEY_LENGTH);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltHex, hashHex] = stored.split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = await scrypt(password, Buffer.from(saltHex, "hex"), expected.length);
  return timingSafeEqual(actual, expected);
}

type UserRow = {
  email: string;
  name: string;
  role: string;
  permissions: string;
  password_hash: string;
  created_at: string;
};

/** Usuarios en SQLite (`server/data/lab.sqlite`). Si había users.json, se migra al arrancar. */
export class UserStore {
  constructor() {
    openDb();
  }

  get size() {
    return (getDb().prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
  }

  list(): PublicUser[] {
    const rows = getDb()
      .prepare("SELECT email, name, role, permissions, password_hash, created_at FROM users ORDER BY created_at ASC")
      .all() as UserRow[];
    return rows.map((r) => toPublic(rowToUser(r)));
  }

  get(email: string): User | undefined {
    const row = getDb()
      .prepare("SELECT email, name, role, permissions, password_hash, created_at FROM users WHERE email = ?")
      .get(normalizeEmail(email)) as UserRow | undefined;
    return row ? rowToUser(row) : undefined;
  }

  async upsert(input: { email: string; name: string; role: Role; password?: string }): Promise<PublicUser> {
    const email = normalizeEmail(input.email);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("Email inválido");
    const existing = this.get(email);
    if (!existing && !input.password) throw new Error("Falta la contraseña");
    if (input.password !== undefined && input.password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`La contraseña tiene que tener al menos ${MIN_PASSWORD_LENGTH} caracteres`);
    }
    const user: User = {
      email,
      name: input.name.trim() || email,
      role: input.role,
      permissions: existing?.permissions ?? [],
      passwordHash: input.password ? await hashPassword(input.password) : existing!.passwordHash,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
    };
    getDb()
      .prepare(
        `INSERT INTO users (email, name, role, permissions, password_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(email) DO UPDATE SET
           name = excluded.name,
           role = excluded.role,
           permissions = excluded.permissions,
           password_hash = excluded.password_hash`,
      )
      .run(user.email, user.name, user.role, JSON.stringify(user.permissions ?? []), user.passwordHash, user.createdAt);
    return toPublic(user);
  }

  /** Reemplaza los permisos de un usuario. */
  setPermissions(email: string, permissions: Permission[]): PublicUser {
    const user = this.get(email);
    if (!user) throw new Error(`No existe el usuario ${email}`);
    user.permissions = [...new Set(permissions)].filter(isPermission).sort();
    getDb()
      .prepare("UPDATE users SET permissions = ? WHERE email = ?")
      .run(JSON.stringify(user.permissions), normalizeEmail(email));
    return toPublic(user);
  }

  remove(email: string): boolean {
    const result = getDb().prepare("DELETE FROM users WHERE email = ?").run(normalizeEmail(email));
    return result.changes > 0;
  }

  /** Verifica credenciales. Siempre corre scrypt para no filtrar por tiempo si el email existe. */
  async authenticate(email: string, password: string): Promise<User | null> {
    const user = this.get(email);
    const ok = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
    return user && ok ? user : null;
  }
}

const DUMMY_HASH = `scrypt$${"00".repeat(16)}$${"00".repeat(KEY_LENGTH)}`;
