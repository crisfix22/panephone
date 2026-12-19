import { randomBytes } from "node:crypto";
import fastifyCookie from "@fastify/cookie";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { config } from "../config.js";
import { audit } from "../db/audit.js";
import { getDb } from "../db/db.js";
import {
  can,
  hashPassword,
  MIN_PASSWORD_LENGTH,
  normalizeEmail,
  toPublic,
  type Permission,
  type PublicUser,
  type UserStore,
} from "./users.js";

const COOKIE = "dl_session";

declare module "fastify" {
  interface FastifyRequest {
    user: PublicUser | null;
  }
}

/** Limita intentos fallidos de login por IP + email (protección básica contra fuerza bruta). */
class LoginThrottle {
  #fails = new Map<string, { count: number; until: number }>();
  static readonly MAX_FAILS = 5;
  static readonly WINDOW_MS = 10 * 60_000;

  blockedFor(key: string): number {
    const entry = this.#fails.get(key);
    if (!entry || entry.until < Date.now()) return 0;
    return entry.count >= LoginThrottle.MAX_FAILS ? entry.until - Date.now() : 0;
  }

  fail(key: string) {
    const entry = this.#fails.get(key);
    const now = Date.now();
    if (!entry || entry.until < now) this.#fails.set(key, { count: 1, until: now + LoginThrottle.WINDOW_MS });
    else entry.count++;
  }

  reset(key: string) {
    this.#fails.delete(key);
  }
}

/**
 * Login con usuario y contraseña. La sesión vive en SQLite (sobrevive reinicios)
 * y el browser solo guarda un id aleatorio en una cookie httpOnly + SameSite=Strict.
 */
export async function registerAuth(app: FastifyInstance, users: UserStore) {
  const throttle = new LoginThrottle();
  const ttlMs = config.session.loginHours * 3_600_000;

  await app.register(fastifyCookie);
  app.decorateRequest("user", null);

  const isSecure = (req: FastifyRequest) =>
    config.session.cookieSecure === "auto" ? req.protocol === "https" : config.session.cookieSecure === "true";

  const purgeExpired = () => {
    getDb().prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now());
  };

  app.addHook("onRequest", async (req) => {
    const id = req.cookies[COOKIE];
    if (!id) return;
    const row = getDb()
      .prepare("SELECT email, expires_at FROM sessions WHERE id = ?")
      .get(id) as { email: string; expires_at: number } | undefined;
    if (!row || row.expires_at < Date.now()) {
      if (row) getDb().prepare("DELETE FROM sessions WHERE id = ?").run(id);
      return;
    }
    const user = users.get(row.email);
    if (!user) {
      // Borraron al usuario: su sesión deja de valer.
      getDb().prepare("DELETE FROM sessions WHERE id = ?").run(id);
      return;
    }
    req.user = toPublic(user);
  });

  // Limpieza periódica de sesiones vencidas.
  setInterval(purgeExpired, 10 * 60_000).unref();
  purgeExpired();

  const startSession = (reply: FastifyReply, req: FastifyRequest, email: string) => {
    const id = randomBytes(32).toString("base64url");
    const expiresAt = Date.now() + ttlMs;
    getDb().prepare("INSERT INTO sessions (id, email, expires_at) VALUES (?, ?, ?)").run(id, email, expiresAt);
    reply.setCookie(COOKIE, id, {
      path: "/",
      httpOnly: true,
      sameSite: "strict",
      secure: isSecure(req),
      maxAge: Math.floor(ttlMs / 1000),
    });
  };

  /** ¿Hay que crear el primer admin? Público: el frontend decide setup vs login. */
  app.get("/api/auth/setup-status", async () => ({
    needsSetup: users.size === 0,
    userEmailDomain: config.userEmailDomain,
  }));

  /**
   * Crea el primer admin cuando la DB no tiene usuarios. Después de esto el endpoint
   * responde 409: el alta de más gente va por Admin o CLI.
   */
  app.post<{ Body: { email?: string; name?: string; password?: string } }>("/api/auth/setup", async (req, reply) => {
    if (users.size > 0) {
      return reply.status(409).send({ error: "El lab ya tiene usuarios. Entrá con tu cuenta." });
    }

    const email = normalizeEmail(String(req.body?.email ?? ""));
    const name = String(req.body?.name ?? "").trim();
    const password = String(req.body?.password ?? "");

    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return reply.status(400).send({ error: "Email inválido" });
    }
    const domain = config.userEmailDomain;
    if (domain && !email.endsWith(`@${domain}`)) {
      return reply.status(400).send({ error: `Solo se aceptan mails @${domain}` });
    }
    if (!name) return reply.status(400).send({ error: "Falta el nombre" });
    if (password.length < MIN_PASSWORD_LENGTH) {
      return reply.status(400).send({ error: `La contraseña tiene que tener al menos ${MIN_PASSWORD_LENGTH} caracteres` });
    }

    // Hash fuera del lock; el INSERT es atómico para no crear dos admins en paralelo.
    const passwordHash = await hashPassword(password);
    const createdAt = new Date().toISOString();
    const db = getDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      const count = (db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
      if (count > 0) {
        db.exec("ROLLBACK");
        return reply.status(409).send({ error: "El lab ya tiene usuarios. Entrá con tu cuenta." });
      }
      db.prepare(
        `INSERT INTO users (email, name, role, permissions, password_hash, created_at)
         VALUES (?, ?, 'admin', '[]', ?, ?)`,
      ).run(email, name.slice(0, 80), passwordHash, createdAt);
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }

    const user = users.get(email)!;
    startSession(reply, req, user.email);
    audit("user.create", { email: user.email, detail: { role: "admin", name: user.name, setup: true } });
    audit("login.ok", { email: user.email, detail: { ip: req.ip, setup: true } });
    req.log.info({ email: user.email }, "primer admin creado (setup)");
    return { user: toPublic(user) };
  });

  app.post<{ Body: { email?: string; password?: string } }>("/api/auth/login", async (req, reply) => {
    if (users.size === 0) {
      return reply.status(409).send({ error: "Todavía no hay usuarios. Creá el primer administrador." });
    }

    const email = String(req.body?.email ?? "");
    const password = String(req.body?.password ?? "");
    const key = `${req.ip}|${email.toLowerCase()}`;

    const blockedMs = throttle.blockedFor(key);
    if (blockedMs > 0) {
      return reply
        .status(429)
        .send({ error: `Demasiados intentos. Probá de nuevo en ${Math.ceil(blockedMs / 60_000)} min.` });
    }

    const user = email && password ? await users.authenticate(email, password) : null;
    if (!user) {
      throttle.fail(key);
      audit("login.fail", { email: email ? normalizeEmail(email) : null, detail: { ip: req.ip } });
      req.log.warn({ email, ip: req.ip }, "login fallido");
      return reply.status(401).send({ error: "Email o contraseña incorrectos" });
    }

    throttle.reset(key);
    startSession(reply, req, user.email);
    audit("login.ok", { email: user.email, detail: { ip: req.ip } });
    req.log.info({ email: user.email }, "login");
    return { user: toPublic(user) };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    const id = req.cookies[COOKIE];
    if (id) {
      const row = getDb().prepare("SELECT email FROM sessions WHERE id = ?").get(id) as { email: string } | undefined;
      getDb().prepare("DELETE FROM sessions WHERE id = ?").run(id);
      if (row) audit("logout", { email: row.email });
    }
    reply.clearCookie(COOKIE, { path: "/" });
    return { ok: true };
  });

  app.get("/api/auth/me", async (req, reply) => {
    if (!req.user) return reply.status(401).send({ error: "No hay sesión" });
    return { user: req.user };
  });

  return {
    /** Cierra todas las sesiones de un usuario (por ejemplo, al borrarlo). */
    logoutUser(email: string) {
      getDb().prepare("DELETE FROM sessions WHERE email = ?").run(normalizeEmail(email));
    },
    /** Emails con al menos un login vigente. */
    onlineEmails(): Set<string> {
      const now = Date.now();
      const rows = getDb()
        .prepare("SELECT DISTINCT email FROM sessions WHERE expires_at > ?")
        .all(now) as { email: string }[];
      return new Set(rows.map((r) => r.email));
    },
  };
}

/** preHandler: exige login. */
export async function requireUser(req: FastifyRequest, reply: FastifyReply) {
  if (!req.user) return reply.status(401).send({ error: "Tenés que iniciar sesión" });
}

/** preHandler: exige rol admin. */
export async function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
  if (!req.user) return reply.status(401).send({ error: "Tenés que iniciar sesión" });
  if (req.user.role !== "admin") return reply.status(403).send({ error: "Solo para administradores" });
}

/** preHandler: exige un permiso (los admin lo tienen siempre). */
export function requirePermission(permission: Permission) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.user) return reply.status(401).send({ error: "Tenés que iniciar sesión" });
    if (!can(req.user, permission)) return reply.status(403).send({ error: "No tenés permiso para esto" });
  };
}
