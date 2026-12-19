import { getDb } from "./db.js";

export type AuditAction =
  | "login.ok"
  | "login.fail"
  | "logout"
  | "user.create"
  | "user.remove"
  | "user.password"
  | "user.permissions"
  | "user.kick"
  | "lease.claim"
  | "lease.queue"
  | "lease.release"
  | "version.upload"
  | "version.current"
  | "version.delete";

export interface AuditEvent {
  id: number;
  at: number;
  action: AuditAction;
  email: string | null;
  actorEmail: string | null;
  detail: Record<string, unknown> | null;
}

export interface UsageMetrics {
  days: number;
  sessions: number;
  avgDurationMinutes: number | null;
  uniqueUsers: number;
  loginFails: number;
  byDay: { day: string; sessions: number; minutes: number }[];
  topModels: { avd: string; sessions: number; minutes: number }[];
}

/** Registra un evento de auditoría (best-effort: no debe romper el request). */
export function audit(
  action: AuditAction,
  opts: {
    email?: string | null;
    actorEmail?: string | null;
    detail?: Record<string, unknown> | null;
  } = {},
) {
  try {
    getDb()
      .prepare(
        `INSERT INTO audit_events (at, action, email, actor_email, detail)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        Date.now(),
        action,
        opts.email ?? null,
        opts.actorEmail ?? null,
        opts.detail ? JSON.stringify(opts.detail) : null,
      );
  } catch {
    // No tirar el request por un fallo de audit.
  }
}

/** Guarda una sesión de emulador terminada (para métricas). */
export function recordLeaseSession(input: {
  id: string;
  email: string;
  name: string;
  avd: string;
  startedAt: number;
  endedAt: number;
  reason: string;
  versionId: string | null;
}) {
  const durationMs = Math.max(0, input.endedAt - input.startedAt);
  try {
    getDb()
      .prepare(
        `INSERT OR REPLACE INTO lease_sessions
         (id, email, name, avd, started_at, ended_at, duration_ms, reason, version_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.email,
        input.name,
        input.avd,
        input.startedAt,
        input.endedAt,
        durationMs,
        input.reason,
        input.versionId,
      );
  } catch {
    // best-effort
  }
}

export function listAudit(limit = 100): AuditEvent[] {
  const rows = getDb()
    .prepare(
      `SELECT id, at, action, email, actor_email, detail
       FROM audit_events
       ORDER BY at DESC
       LIMIT ?`,
    )
    .all(Math.min(Math.max(limit, 1), 500)) as {
    id: number;
    at: number;
    action: string;
    email: string | null;
    actor_email: string | null;
    detail: string | null;
  }[];

  return rows.map((r) => ({
    id: r.id,
    at: r.at,
    action: r.action as AuditAction,
    email: r.email,
    actorEmail: r.actor_email,
    detail: parseDetail(r.detail),
  }));
}

export function usageMetrics(days = 30): UsageMetrics {
  const since = Date.now() - days * 86_400_000;
  const db = getDb();

  const sessionStats = db
    .prepare(
      `SELECT COUNT(*) AS sessions,
              COALESCE(SUM(duration_ms), 0) AS total_ms,
              COUNT(DISTINCT email) AS unique_users
       FROM lease_sessions
       WHERE ended_at >= ?`,
    )
    .get(since) as { sessions: number; total_ms: number; unique_users: number };

  const loginFails = (
    db.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'login.fail' AND at >= ?`).get(since) as {
      n: number;
    }
  ).n;

  const byDayRows = db
    .prepare(
      `SELECT date(ended_at / 1000, 'unixepoch', 'localtime') AS day,
              COUNT(*) AS sessions,
              COALESCE(SUM(duration_ms), 0) AS total_ms
       FROM lease_sessions
       WHERE ended_at >= ?
       GROUP BY day
       ORDER BY day ASC`,
    )
    .all(since) as { day: string; sessions: number; total_ms: number }[];

  const topModels = db
    .prepare(
      `SELECT avd,
              COUNT(*) AS sessions,
              COALESCE(SUM(duration_ms), 0) AS total_ms
       FROM lease_sessions
       WHERE ended_at >= ?
       GROUP BY avd
       ORDER BY sessions DESC
       LIMIT 8`,
    )
    .all(since) as { avd: string; sessions: number; total_ms: number }[];

  const sessions = sessionStats.sessions;
  return {
    days,
    sessions,
    avgDurationMinutes: sessions > 0 ? Math.round((sessionStats.total_ms / sessions / 60_000) * 10) / 10 : null,
    uniqueUsers: sessionStats.unique_users,
    loginFails,
    byDay: byDayRows.map((r) => ({
      day: r.day,
      sessions: r.sessions,
      minutes: Math.round(r.total_ms / 60_000),
    })),
    topModels: topModels.map((r) => ({
      avd: r.avd,
      sessions: r.sessions,
      minutes: Math.round(r.total_ms / 60_000),
    })),
  };
}

function parseDetail(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Etiquetas cortas en español para el panel de admin. */
export const AUDIT_LABELS: Record<AuditAction, string> = {
  "login.ok": "Login",
  "login.fail": "Login fallido",
  logout: "Logout",
  "user.create": "Usuario creado",
  "user.remove": "Usuario borrado",
  "user.password": "Contraseña regenerada",
  "user.permissions": "Permisos cambiados",
  "user.kick": "Usuario echado",
  "lease.claim": "Tomó emulador",
  "lease.queue": "Entró a la fila",
  "lease.release": "Liberó emulador",
  "version.upload": "Subió versión",
  "version.current": "Marcó vigente",
  "version.delete": "Borró versión",
};
