import type { FastifyInstance } from "fastify";
import type { EmulatorManager } from "../android/emulator-manager.js";
import { requireAdmin } from "../auth/auth.js";
import { generatePassword, isPermission, normalizeEmail, type Role, type UserStore } from "../auth/users.js";
import { config } from "../config.js";
import { AUDIT_LABELS, audit, listAudit, usageMetrics } from "../db/audit.js";
import { LeaseError, type LeaseManager } from "../leases/lease-manager.js";
import type { RecordingManager } from "../recordings/recording-manager.js";

interface Deps {
  users: UserStore;
  emulators: EmulatorManager;
  leases: LeaseManager;
  recordings: RecordingManager;
  auth: { logoutUser(email: string): void; onlineEmails(): Set<string> };
  /** Link público de ngrok, si está activo. */
  publicUrl: () => string | null;
  versionName: (id: string | null) => string | null;
}

/** Panel de admin: estado de emuladores, sesiones, filas y usuarios, y acciones para destrabar. */
export async function registerAdminRoutes(app: FastifyInstance, deps: Deps) {
  const { users, emulators, leases, recordings, auth } = deps;

  await app.register(async (scope) => {
    scope.addHook("preHandler", requireAdmin);

    scope.get("/api/admin/overview", async () => {
      const models = await emulators.listModels();
      const names = new Map(models.map((m) => [m.id, m.displayName]));
      const online = auth.onlineEmails();
      const { idleMinutes, maxMinutes } = config.session;

      return {
        models: models.map((m) => ({
          ...m,
          inUseBy: leases.leaseFor(m.id)?.name ?? null,
          queueLength: leases.queueOf(m.id).length,
        })),
        sessions: leases.leases.map((l) => {
          const active = l.state === "active" && l.startedAt !== null;
          const rec = recordings.activeOf(l.email);
          return {
            avd: l.avd,
            modelName: names.get(l.avd) ?? l.avd,
            email: l.email,
            name: l.name,
            state: l.state,
            createdAt: l.createdAt,
            startedAt: l.startedAt,
            lastInputAt: l.lastInputAt,
            idleDeadline: active ? l.lastInputAt + idleMinutes * 60_000 : null,
            hardDeadline: active ? l.startedAt! + maxMinutes * 60_000 : null,
            recording: rec ? { id: rec.id, startedAt: rec.startedAt } : null,
            versionName: deps.versionName(l.versionId),
            preparing: l.preparing,
          };
        }),
        queues: models
          .map((m) => ({
            avd: m.id,
            modelName: m.displayName,
            entries: leases.queueOf(m.id).map((q) => ({ email: q.email, name: q.name, joinedAt: q.joinedAt })),
          }))
          .filter((q) => q.entries.length > 0),
        users: users.list().map((u) => ({ ...u, online: online.has(u.email) })),
        settings: {
          maxEmulators: config.maxEmulators,
          idleMinutes,
          maxMinutes,
          resetAppOnRelease: config.session.resetAppOnRelease,
          appPackage: config.appPackage,
          recordingRetentionDays: config.recordings.retentionDays,
          publicUrl: deps.publicUrl(),
          userEmailDomain: config.userEmailDomain,
        },
        metrics: usageMetrics(30),
        activity: listAudit(80).map((e) => ({
          ...e,
          label: AUDIT_LABELS[e.action] ?? e.action,
        })),
      };
    });

    /** Enciende un emulador sin asignarlo (para tenerlo listo antes de que alguien lo pida). */
    scope.post<{ Params: { avd: string } }>("/api/admin/models/:avd/start", async (req) => {
      await emulators.ensureStarted(req.params.avd);
      return { ok: true };
    });

    /** Apaga un emulador que encendió el lab (primero libera la sesión, si hay). */
    scope.post<{ Params: { avd: string } }>("/api/admin/models/:avd/stop", async (req) => {
      await leases.release(req.params.avd, "admin");
      await emulators.stop(req.params.avd);
      return { ok: true };
    });

    /** Termina la sesión de quien esté usando ese emulador (le avisa y pasa el siguiente de la fila). */
    scope.post<{ Params: { avd: string } }>("/api/admin/leases/:avd/release", async (req) => {
      if (!leases.leaseFor(req.params.avd)) throw new LeaseError("Ese emulador no tiene una sesión activa", 404);
      await leases.release(req.params.avd, "admin");
      req.log.info({ avd: req.params.avd, by: req.user!.email }, "sesión terminada por admin");
      return { ok: true };
    });

    scope.post<{ Params: { avd: string }; Body: { email?: string } }>(
      "/api/admin/queues/:avd/remove",
      async (req) => {
        const email = normalizeEmail(String(req.body?.email ?? ""));
        if (!leases.removeFromQueue(req.params.avd, email)) throw new LeaseError("Esa persona no está en la fila", 404);
        return { ok: true };
      },
    );

    /** Reemplaza los permisos de un user (los admin ya tienen todos). */
    scope.post<{ Body: { email?: string; permissions?: string[] } }>("/api/admin/users/permissions", async (req) => {
      const email = normalizeEmail(String(req.body?.email ?? ""));
      const user = users.get(email);
      if (!user) throw new LeaseError("No existe ese usuario", 404);
      if (user.role === "admin") throw new LeaseError("Es admin: ya tiene todos los permisos", 400);
      const requested = Array.isArray(req.body?.permissions) ? req.body!.permissions!.map(String) : [];
      const invalid = requested.filter((p) => !isPermission(p));
      if (invalid.length) throw new LeaseError(`Permisos inválidos: ${invalid.join(", ")}`, 400);
      const saved = users.setPermissions(email, requested.filter(isPermission));
      audit("user.permissions", {
        email,
        actorEmail: req.user!.email,
        detail: { permissions: saved.permissions ?? [] },
      });
      req.log.info({ email, permissions: saved.permissions, by: req.user!.email }, "permisos cambiados");
      return { user: saved };
    });

    /** Alta de usuario. La contraseña la genera el servidor y se devuelve una sola vez. */
    scope.post<{ Body: { email?: string; name?: string; role?: string; permissions?: string[] } }>(
      "/api/admin/users",
      async (req) => {
        const email = normalizeEmail(String(req.body?.email ?? ""));
        const name = String(req.body?.name ?? "").trim();
        const role = String(req.body?.role ?? "user");
        if (role !== "admin" && role !== "user") throw new LeaseError("Rol inválido", 400);
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new LeaseError("Email inválido", 400);
        const domain = config.userEmailDomain;
        if (domain && !email.endsWith(`@${domain}`)) throw new LeaseError(`Solo se aceptan mails @${domain}`, 400);
        if (!name) throw new LeaseError("Falta el nombre", 400);
        if (users.get(email)) throw new LeaseError("Ya existe un usuario con ese mail", 409);
        const requested = Array.isArray(req.body?.permissions) ? req.body!.permissions!.map(String) : [];
        const invalid = requested.filter((p) => !isPermission(p));
        if (invalid.length) throw new LeaseError(`Permisos inválidos: ${invalid.join(", ")}`, 400);

        const password = generatePassword();
        await users.upsert({ email, name: name.slice(0, 80), role: role as Role, password });
        const user = users.setPermissions(email, role === "user" ? requested.filter(isPermission) : []);
        audit("user.create", { email, actorEmail: req.user!.email, detail: { role, name: user.name } });
        req.log.info({ email, role, by: req.user!.email }, "usuario creado por admin");
        return { user, password };
      },
    );

    /** Genera una contraseña nueva (se muestra una vez) y cierra las sesiones abiertas de esa persona. */
    scope.post<{ Body: { email?: string } }>("/api/admin/users/password", async (req) => {
      const email = normalizeEmail(String(req.body?.email ?? ""));
      const user = users.get(email);
      if (!user) throw new LeaseError("No existe ese usuario", 404);
      const password = generatePassword();
      await users.upsert({ email, name: user.name, role: user.role, password });
      if (email !== req.user!.email) auth.logoutUser(email);
      audit("user.password", { email, actorEmail: req.user!.email });
      req.log.info({ email, by: req.user!.email }, "contraseña regenerada por admin");
      return { password };
    });

    /** Borra un usuario: termina su sesión con el emulador y lo saca del lab. */
    scope.post<{ Body: { email?: string } }>("/api/admin/users/remove", async (req) => {
      const email = normalizeEmail(String(req.body?.email ?? ""));
      if (!users.get(email)) throw new LeaseError("No existe ese usuario", 404);
      if (email === req.user!.email) throw new LeaseError("No podés borrarte a vos mismo", 400);
      await leases.leave(email, "admin");
      auth.logoutUser(email);
      users.remove(email);
      audit("user.remove", { email, actorEmail: req.user!.email });
      req.log.info({ email, by: req.user!.email }, "usuario borrado por admin");
      return { ok: true };
    });

    /** Echa a alguien del lab: termina su sesión con el emulador, la saca de la fila y cierra su login. */
    scope.post<{ Body: { email?: string } }>("/api/admin/users/logout", async (req) => {
      const email = normalizeEmail(String(req.body?.email ?? ""));
      if (!users.get(email)) throw new LeaseError("No existe ese usuario", 404);
      if (email === req.user!.email) throw new LeaseError("No podés echarte a vos mismo", 400);
      await leases.leave(email, "admin");
      auth.logoutUser(email);
      audit("user.kick", { email, actorEmail: req.user!.email });
      req.log.info({ email, by: req.user!.email }, "usuario echado por admin");
      return { ok: true };
    });
  });
}
