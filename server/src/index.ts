import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import fastifyMultipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import Fastify from "fastify";
import type { WebSocket } from "ws";
import { EmulatorManager, EmulatorManagerError } from "./android/emulator-manager.js";
import { APP_VERSION } from "./app-version.js";
import { registerAdminRoutes } from "./admin/admin-routes.js";
import { registerAuth, requirePermission, requireUser } from "./auth/auth.js";
import { can, UserStore } from "./auth/users.js";
import { config } from "./config.js";
import { audit, recordLeaseSession } from "./db/audit.js";
import { closeDb, openDb } from "./db/db.js";
import { LeaseError, LeaseManager, RELEASE_MESSAGES } from "./leases/lease-manager.js";
import { RecordingError, RecordingManager, type RecordingMeta } from "./recordings/recording-manager.js";
import type { ClientMessage, ServerMessage } from "./stream/protocol.js";
import { ScrcpySessionRegistry } from "./stream/scrcpy-session.js";
import { startNgrok, type Tunnel } from "./tunnel/ngrok.js";
import { supportsAbi } from "./versions/apk-info.js";
import { bindAppVersions, resolveAppPackage } from "./versions/app-target.js";
import { ensureInstalled } from "./versions/installer.js";
import { VersionError, VersionStore, type AppVersion } from "./versions/version-store.js";

const app = Fastify({
  logger: { level: process.env.LOG_LEVEL || "info" },
  // Confiamos en X-Forwarded-* solo si el request viene de esta misma máquina (ngrok / reverse proxy local).
  trustProxy: "127.0.0.1,::1",
});
openDb();
const users = new UserStore();
const emulators = new EmulatorManager();
const leases = new LeaseManager(emulators);
const scrcpy = new ScrcpySessionRegistry();
const recordings = new RecordingManager();
recordings.start();
const versions = new VersionStore();
bindAppVersions((versionId) => {
  const version = versionId ? versions.get(versionId) : versions.current();
  return version?.packageName ?? null;
});

const versionSummary = (v: AppVersion | null) => (v ? { id: v.id, name: v.name, versionName: v.versionName } : null);
const versionOf = (id: string | null) => versionSummary(id ? versions.get(id) : null);

/** Estado del usuario + su grabación en curso + la versión de la app de su sesión. */
const myState = (email: string) => {
  const rec = recordings.activeOf(email);
  const state = leases.stateOf(email);
  return {
    ...state,
    version: "versionId" in state ? versionOf(state.versionId) : null,
    recording: rec ? { id: rec.id, startedAt: rec.startedAt } : null,
  };
};

/** Antes de abrir la app: instala la versión elegida si el emulador tiene otra. */
leases.prepare = async (lease, serial, { clearData, status }) => {
  if (!lease.versionId) return;
  const version = versions.get(lease.versionId);
  if (!version) throw new Error("Esa versión ya no existe; elegí otra");
  const model = (await emulators.listModels()).find((m) => m.id === lease.avd);
  if (model && !supportsAbi(version.abis, model.abi)) {
    throw new Error(`${version.name} no trae código para ${model.abi} (este emulador)`);
  }
  status(`Instalando ${version.name}…`);
  const installed = await ensureInstalled(serial, version, versions.apkPath(version.id));
  app.log.info({ avd: lease.avd, version: version.name, installed }, "versión lista");
  if (clearData) {
    status("Borrando los datos de la versión anterior…");
    await emulators.resetApp(serial, resolveAppPackage(lease.versionId));
  }
};

const canSee = (user: { email: string; role: string }, meta: RecordingMeta) =>
  user.role === "admin" || meta.email === user.email;

/** Nombre legible para la descarga: panephone_<modelo>_<fecha>_<persona>.mp4 (solo ASCII). */
function downloadName(meta: RecordingMeta) {
  const d = new Date(meta.startedAt);
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}`;
  const who = meta.email.split("@")[0]!;
  return `panephone_${meta.avd}_${date}_${who}.mp4`.normalize("NFKD").replace(/[^\w.-]+/g, "_");
}

await app.register(fastifyWebsocket, { options: { maxPayload: 64 * 1024 } });
await app.register(fastifyMultipart, {
  limits: { fileSize: config.versions.maxUploadMb * 1024 * 1024, files: 1, fields: 5, fieldSize: 4096 },
});
// Solo para reply.sendFile de las grabaciones (con soporte de Range para el reproductor); no publica rutas.
await app.register(fastifyStatic, { root: recordings.dir, serve: false });
const auth = await registerAuth(app, users);

app.setErrorHandler((error, _req, reply) => {
  if (error instanceof EmulatorManagerError ||
    error instanceof LeaseError ||
    error instanceof RecordingError ||
    error instanceof VersionError) {
    return reply.status(error.statusCode).send({ error: error.message });
  }
  app.log.error(error);
  return reply.status(500).send({ error: "Error interno del servidor" });
});

// ---------- API pública ----------

app.get("/api/health", async () => ({ ok: true, version: APP_VERSION }));

app.addHook("onSend", async (_req, reply) => {
  // Self-hosted labs should not be indexed if someone exposes them.
  reply.header("X-Robots-Tag", "noindex, nofollow");
});

// ---------- API con login ----------

app.register(async (scope) => {
  scope.addHook("preHandler", requireUser);

  scope.get("/api/models", async () => {
    const models = await emulators.listModels();
    return {
      models: models.map((m) => {
        const lease = leases.leaseFor(m.id);
        return {
          ...m,
          inUseBy: lease ? lease.name : null,
          queueLength: leases.queueOf(m.id).length,
        };
      }),
      maxEmulators: config.maxEmulators,
      appPackage: config.appPackage,
      limits: { idleMinutes: config.session.idleMinutes, maxMinutes: config.session.maxMinutes },
    };
  });

  /** Estado del usuario (sin sesión, en cola, encendiendo o usando). El browser lo consulta cada pocos segundos. */
  scope.get("/api/me/state", async (req) => myState(req.user!.email));

  scope.post<{ Params: { avd: string }; Body: { versionId?: string } | undefined }>(
    "/api/models/:avd/claim",
    async (req) => {
      const user = req.user!;
      const currentId = versions.currentId();
      const requested = req.body?.versionId || currentId;
      if (requested !== currentId) {
        if (!can(user, "versions.switch")) throw new VersionError("No tenés permiso para elegir otra versión", 403);
        if (!requested || !versions.get(requested)) throw new VersionError("No existe esa versión", 404);
      }
      const before = leases.stateOf(user.email);
      await leases.claim(user, req.params.avd, requested);
      const after = myState(user.email);
      if (after.state === "queued" && before.state !== "queued") {
        audit("lease.queue", { email: user.email, detail: { avd: req.params.avd, position: after.position } });
      } else if (
        (after.state === "booting" || after.state === "active") &&
        before.state !== "booting" &&
        before.state !== "active"
      ) {
        audit("lease.claim", {
          email: user.email,
          detail: { avd: req.params.avd, versionId: requested },
        });
      }
      return after;
    },
  );

  // ----- Versiones de la app -----

  /** Quien puede cambiar o administrar ve todas; el resto, solo la vigente. */
  scope.get("/api/versions", async (req) => {
    const user = req.user!;
    const currentId = versions.currentId();
    const all = can(user, "versions.switch") || can(user, "versions.manage");
    return {
      currentId,
      versions: all ? versions.list() : versions.list().filter((v) => v.id === currentId),
      maxUploadMb: config.versions.maxUploadMb,
    };
  });

  scope.post<{ Body: { versionId?: string } }>(
    "/api/me/version",
    { preHandler: requirePermission("versions.switch") },
    async (req) => {
      const id = String(req.body?.versionId ?? "");
      if (!versions.get(id)) throw new VersionError("No existe esa versión", 404);
      const lease = leases.leaseOf(req.user!.email);
      leases.switchVersion(req.user!.email, id);
      audit("version.current", {
        email: req.user!.email,
        detail: { versionId: id, name: versions.get(id)?.name, avd: lease?.avd ?? null, scope: "session" },
      });
      return myState(req.user!.email);
    },
  );

  scope.post("/api/me/leave", async (req) => {
    await leases.leave(req.user!.email, "user");
    return myState(req.user!.email);
  });

  // ----- Grabaciones -----

  scope.post("/api/me/recording/start", async (req) => {
    const user = req.user!;
    const lease = leases.leaseOf(user.email);
    if (!lease || lease.state !== "active") throw new RecordingError("Necesitás un emulador en uso para grabar", 409);
    const serial = emulators.serialOf(lease.avd);
    if (!serial) throw new RecordingError("El emulador no está encendido", 409);
    const session = scrcpy.get(serial);
    await session.ready;
    const model = (await emulators.listModels()).find((m) => m.id === lease.avd);
    const meta = await recordings.begin(
      user,
      lease.avd,
      model?.displayName ?? lease.avd,
      session,
      versionOf(lease.versionId),
    );
    req.log.info({ id: meta.id, email: user.email, avd: lease.avd }, "grabación iniciada");
    return myState(user.email);
  });

  scope.post("/api/me/recording/stop", async (req) => {
    const meta = await recordings.stop(req.user!.email, null);
    return { ...myState(req.user!.email), stopped: meta };
  });

  scope.get<{ Querystring: { all?: string } }>("/api/recordings", async (req) => {
    const user = req.user!;
    const all = user.role === "admin" && req.query.all === "1";
    return {
      recordings: recordings.list(user.email, all),
      retentionDays: config.recordings.retentionDays,
      maxMinutes: config.recordings.maxMinutes,
    };
  });

  scope.get<{ Params: { id: string }; Querystring: { download?: string } }>(
    "/api/recordings/:id/file",
    async (req, reply) => {
      const meta = recordings.get(req.params.id);
      if (!meta || !canSee(req.user!, meta)) throw new RecordingError("No existe esa grabación", 404);
      const name = downloadName(meta);
      reply.header(
        "Content-Disposition",
        `${req.query.download === "1" ? "attachment" : "inline"}; filename="${name}"`,
      );
      reply.header("Cache-Control", "private, no-store");
      return reply.sendFile(recordings.fileName(meta.id));
    },
  );

  scope.delete<{ Params: { id: string } }>("/api/recordings/:id", async (req) => {
    const meta = recordings.get(req.params.id);
    if (!meta || !canSee(req.user!, meta)) throw new RecordingError("No existe esa grabación", 404);
    recordings.remove(meta.id);
    req.log.info({ id: meta.id, by: req.user!.email, owner: meta.email }, "grabación borrada");
    return { ok: true };
  });
});

// ---------- API de admin ----------

/** Link público de ngrok, cuando se arranca con --ngrok. */
let publicUrl: string | null = null;

await registerAdminRoutes(app, {
  users,
  emulators,
  leases,
  recordings,
  auth,
  publicUrl: () => publicUrl,
  versionName: (id) => (id ? (versions.get(id)?.name ?? null) : null),
});

// ---------- Administrar versiones (permiso versions.manage) ----------

app.register(async (scope) => {
  scope.addHook("preHandler", requirePermission("versions.manage"));

  /** multipart: campos name y notes, y después el archivo .apk. */
  scope.post("/api/versions", async (req) => {
    const file = await req.file();
    if (!file) throw new VersionError("Falta el archivo .apk", 400);
    const field = (name: string) => {
      const f = file.fields[name];
      return f && !Array.isArray(f) && f.type === "field" ? String(f.value) : "";
    };
    const emulatorAbis = (await emulators.listModels()).map((m) => m.abi).filter((a): a is string => !!a);
    const version = await versions.add(
      file.file,
      { name: field("name"), notes: field("notes"), uploadedBy: req.user!, emulatorAbis },
      () => file.file.truncated,
    );
    audit("version.upload", {
      email: req.user!.email,
      detail: { id: version.id, name: version.name },
    });
    req.log.info({ id: version.id, name: version.name, by: req.user!.email }, "versión subida");
    return { version, currentId: versions.currentId() };
  });

  scope.patch<{ Params: { id: string }; Body: { name?: string; notes?: string } }>("/api/versions/:id", async (req) =>
    versions.update(req.params.id, { name: req.body?.name, notes: req.body?.notes }),
  );

  scope.post<{ Params: { id: string } }>("/api/versions/:id/current", async (req) => {
    versions.setCurrent(req.params.id);
    audit("version.current", {
      email: req.user!.email,
      detail: { versionId: req.params.id, name: versions.get(req.params.id)?.name, scope: "lab" },
    });
    req.log.info({ id: req.params.id, by: req.user!.email }, "versión vigente cambiada");
    return { currentId: versions.currentId() };
  });

  scope.delete<{ Params: { id: string } }>("/api/versions/:id", async (req) => {
    if (leases.leases.some((l) => l.versionId === req.params.id && l.preparing)) {
      throw new VersionError("Se está instalando ahora en un emulador; probá en un rato", 409);
    }
    const removed = versions.get(req.params.id);
    versions.remove(req.params.id);
    audit("version.delete", {
      email: req.user!.email,
      detail: { versionId: req.params.id, name: removed?.name ?? null },
    });
    req.log.info({ id: req.params.id, by: req.user!.email }, "versión borrada");
    return { ok: true };
  });
});

// ---------- Streaming ----------

/** WebSockets abiertos por lease, para cerrarlos cuando el lease termina. */
const socketsByLease = new Map<string, Set<WebSocket>>();

leases.on("released", (lease, reason) => {
  // Primero se corta la grabación: lo que pase después (reset de la app, otra persona) no se graba.
  void recordings.stop(lease.email, "Terminó la sesión con el emulador");
  const sockets = socketsByLease.get(lease.id);
  socketsByLease.delete(lease.id);
  const endedAt = Date.now();
  const startedAt = lease.startedAt ?? lease.createdAt;
  recordLeaseSession({
    id: lease.id,
    email: lease.email,
    name: lease.name,
    avd: lease.avd,
    startedAt,
    endedAt,
    reason,
    versionId: lease.versionId,
  });
  audit("lease.release", {
    email: lease.email,
    detail: {
      avd: lease.avd,
      reason,
      durationMs: Math.max(0, endedAt - startedAt),
      versionId: lease.versionId,
    },
  });
  app.log.info({ avd: lease.avd, email: lease.email, reason }, "lease liberado");
  for (const ws of sockets ?? []) {
    ws.send(JSON.stringify({ t: "closed", reason: RELEASE_MESSAGES[reason], leaseEnded: true } satisfies ServerMessage));
    ws.close(1000, "lease-ended");
  }
});

app.get<{ Params: { avd: string } }>("/ws/stream/:avd", { websocket: true }, async (socket, req) => {
  const send = (msg: ServerMessage) => socket.send(JSON.stringify(msg));
  const reject = (message: string) => {
    send({ t: "error", message });
    socket.close(1008, "forbidden");
  };

  if (!req.user) return reject("Tenés que iniciar sesión");
  const lease = leases.leaseOf(req.user.email);
  if (!lease || lease.avd !== req.params.avd) return reject("No tenés este emulador asignado");
  if (lease.state !== "active") return reject("El emulador todavía se está encendiendo");

  const serial = emulators.serialOf(lease.avd);
  if (!serial) return reject("El emulador no está encendido");

  let sockets = socketsByLease.get(lease.id);
  if (!sockets) socketsByLease.set(lease.id, (sockets = new Set()));
  sockets.add(socket);

  const session = scrcpy.get(serial);
  emulators.viewerJoined(serial);

  socket.on("message", (raw, isBinary) => {
    if (isBinary) return;
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    // Solo el dueño de un lease vigente controla el emulador.
    if (leases.leaseFor(lease.avd)?.id !== lease.id) return;
    leases.touch(lease.id);
    session
      .handleMessage(msg, resolveAppPackage(lease.versionId))
      .catch((err) => req.log.warn({ err }, "control message failed"));
  });

  socket.on("close", () => {
    socketsByLease.get(lease.id)?.delete(socket);
    session.removeViewer(socket);
    emulators.viewerLeft(serial);
  });

  try {
    send({ t: "status", message: "Conectando con el emulador…" });
    await session.addViewer(socket);
  } catch (err) {
    req.log.error({ err }, "scrcpy start failed");
    send({ t: "error", message: "No se pudo iniciar el streaming del emulador" });
    socket.close(1011, "scrcpy-failed");
  }
});

// ---------- Frontend (build de producción) ----------

const webDist = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist");
if (existsSync(webDist)) {
  await app.register(fastifyStatic, { root: webDist, decorateReply: false });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith("/api") || req.url.startsWith("/ws")) return reply.status(404).send({ error: "Not found" });
    return reply.sendFile("index.html", webDist);
  });
}

// ---------- Arranque ----------

if (config.ngrok.enabled && !existsSync(webDist)) {
  // Con ngrok se comparte el puerto del servidor, que sirve el frontend compilado (no el de Vite).
  console.error("\nPara compartir con ngrok primero compilá el frontend:\n  npm run share   (o npm run build && npm start -- --ngrok)\n");
  process.exit(1);
}

if (users.size === 0) {
  app.log.warn("No hay usuarios. Abrí el lab en el browser para crear el primer administrador.");
}

emulators.start();
leases.start();

let tunnel: Tunnel | null = null;

const shutdown = async () => {
  tunnel?.close();
  leases.stop();
  await recordings.stopAll();
  await scrcpy.closeAll();
  await emulators.dispose();
  await app.close();
  closeDb();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port: config.port, host: config.host });

if (config.ngrok.enabled) {
  const testUsers = users.list().filter((u) => u.email.endsWith("@lab.test"));
  if (testUsers.length) {
    app.log.warn(
      `Hay usuarios de prueba (${testUsers.map((u) => u.email).join(", ")}). Borralos antes de compartir: npm run user -- remove <email>`,
    );
  }
  try {
    tunnel = await startNgrok(config.port);
    publicUrl = tunnel.url;
    tunnel.onExit = (reason) => {
      publicUrl = null;
      app.log.error({ reason }, "ngrok se cerró: el link público dejó de funcionar");
    };
    const lines = [
      "Panephone shared with ngrok",
      "",
      `  ${tunnel.url}`,
      "",
      config.ngrok.allowEmailDomain
        ? `Asks for ${config.ngrok.oauthProvider} login and only allows @${config.ngrok.allowEmailDomain}; then the lab login.`
        : "Anyone with the link reaches the lab login.\nTo also require a company account: NGROK_ALLOW_EMAIL_DOMAIN=example.com",
      "Share the link only with people you trust. Ctrl+C closes it.",
    ].flatMap((l) => l.split("\n"));
    const width = Math.max(...lines.map((l) => l.length)) + 4;
    console.log(`\n┌${"─".repeat(width)}┐`);
    for (const l of lines) console.log(`│  ${l.padEnd(width - 2)}│`);
    console.log(`└${"─".repeat(width)}┘\n`);
  } catch (err) {
    app.log.error(`No se pudo abrir ngrok: ${(err as Error).message}`);
    app.log.error("El lab sigue funcionando en local, sin link público.");
  }
}
