import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PublicUser } from "../auth/users.js";
import { config } from "../config.js";
import type { PacketSink, ScrcpySession } from "../stream/scrcpy-session.js";
import { Mp4Recorder } from "./mp4-recorder.js";

export interface RecordingMeta {
  id: string;
  email: string;
  name: string;
  avd: string;
  modelName: string;
  width: number;
  height: number;
  startedAt: number;
  endedAt: number | null;
  durationSeconds: number | null;
  bytes: number | null;
  /** interrupted: el servidor se cortó mientras grababa (el archivo llega hasta ahí). */
  status: "recording" | "done" | "failed" | "interrupted";
  /** Por qué terminó, si no fue el usuario. */
  endReason: string | null;
  /** Versión de la app con la que se grabó (null = sin versión del lab). */
  appVersion?: { id: string; name: string; versionName: string } | null;
}

export class RecordingError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
  }
}

interface Active {
  meta: RecordingMeta;
  recorder: Mp4Recorder;
  session: ScrcpySession;
  sink: PacketSink;
  maxTimer: NodeJS.Timeout;
  stopping?: Promise<RecordingMeta>;
}

const ID_RE = /^[0-9a-f-]{36}$/;

/**
 * Grabaciones guardadas en data/recordings: <id>.mp4 + <id>.json (metadata).
 * Una grabación activa por persona; termina cuando la persona la frena, cuando termina su
 * sesión con el emulador, al llegar al máximo o si se corta el streaming.
 */
export class RecordingManager extends EventEmitter<{ ended: [RecordingMeta] }> {
  readonly dir = config.recordings.dir;
  #active = new Map<string, Active>();
  #cleanupTimer?: NodeJS.Timeout;

  start() {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    // Lo que quedó "grabando" de una corrida anterior se cortó con el servidor.
    for (const meta of this.#readAll()) {
      if (meta.status !== "recording") continue;
      const bytes = this.#size(meta.id);
      if (!bytes) rmSync(this.#metaFile(meta.id), { force: true });
      else this.#save({ ...meta, status: "interrupted", endedAt: meta.endedAt ?? Date.now(), bytes });
    }
    this.cleanup();
    this.#cleanupTimer = setInterval(() => this.cleanup(), 60 * 60_000);
  }

  async stopAll() {
    clearInterval(this.#cleanupTimer);
    await Promise.all([...this.#active.keys()].map((email) => this.stop(email, "El servidor se apagó")));
  }

  activeOf(email: string): RecordingMeta | null {
    return this.#active.get(email)?.meta ?? null;
  }

  async begin(
    user: PublicUser,
    avd: string,
    modelName: string,
    session: ScrcpySession,
    appVersion: RecordingMeta["appVersion"] = null,
  ): Promise<RecordingMeta> {
    if (this.#active.has(user.email)) throw new RecordingError("Ya estás grabando", 409);

    const id = randomUUID();
    const meta: RecordingMeta = {
      id,
      email: user.email,
      name: user.name,
      avd,
      modelName,
      appVersion,
      width: session.width,
      height: session.height,
      startedAt: Date.now(),
      endedAt: null,
      durationSeconds: null,
      bytes: null,
      status: "recording",
      endReason: null,
    };
    const recorder = new Mp4Recorder(this.#file(id), () => session.width, () => session.height);
    const sink: PacketSink = {
      onPacket: (p, replay) => recorder.push(p, replay),
      onClosed: (reason) => void this.stop(user.email, `Se cortó el streaming: ${reason}`),
    };
    const active: Active = {
      meta,
      recorder,
      session,
      sink,
      maxTimer: setTimeout(
        () => void this.stop(user.email, `Llegó al máximo de ${config.recordings.maxMinutes} min`),
        config.recordings.maxMinutes * 60_000,
      ),
    };
    // Se registra antes de cualquier await: dos clics seguidos no abren dos grabaciones.
    this.#active.set(user.email, active);
    recorder.onFatal = (err) => void this.stop(user.email, err.message);

    try {
      await recorder.start();
      this.#save(meta);
      await session.addSink(sink);
    } catch (err) {
      clearTimeout(active.maxTimer);
      this.#active.delete(user.email);
      session.removeSink(sink);
      rmSync(this.#file(id), { force: true });
      rmSync(this.#metaFile(id), { force: true });
      throw err;
    }
    return meta;
  }

  /** Termina la grabación activa de esa persona. reason = null si la frenó ella. */
  stop(email: string, reason: string | null): Promise<RecordingMeta | null> {
    const active = this.#active.get(email);
    if (!active) return Promise.resolve(null);
    active.stopping ??= this.#finish(active, reason);
    return active.stopping;
  }

  async #finish(active: Active, reason: string | null): Promise<RecordingMeta> {
    const { meta, recorder, session, sink } = active;
    clearTimeout(active.maxTimer);
    session.removeSink(sink);
    let duration = 0;
    let failed = recorder.error !== undefined;
    try {
      duration = await recorder.stop();
    } catch (err) {
      console.error("[recordings] no se pudo cerrar el MP4", err);
      failed = true;
    }
    this.#active.delete(meta.email);

    const done: RecordingMeta = {
      ...meta,
      endedAt: Date.now(),
      durationSeconds: Math.round(duration * 10) / 10,
      bytes: this.#size(meta.id),
      status: failed && !duration ? "failed" : "done",
      endReason: reason ?? recorder.error?.message ?? null,
    };
    if (!duration) {
      // No llegó ningún cuadro: no hay nada que guardar.
      rmSync(this.#file(meta.id), { force: true });
      rmSync(this.#metaFile(meta.id), { force: true });
    } else {
      this.#save(done);
    }
    this.emit("ended", done);
    return done;
  }

  /** Las de esa persona, o todas si all = true (admin). Más nuevas primero. */
  list(email: string, all: boolean): RecordingMeta[] {
    return this.#readAll()
      .filter((m) => all || m.email === email)
      .map((m) => this.#active.get(m.email)?.meta.id === m.id ? this.#active.get(m.email)!.meta : m)
      .sort((a, b) => b.startedAt - a.startedAt);
  }

  get(id: string): RecordingMeta | null {
    if (!ID_RE.test(id)) return null;
    try {
      return JSON.parse(readFileSync(this.#metaFile(id), "utf8")) as RecordingMeta;
    } catch {
      return null;
    }
  }

  /** Nombre del archivo dentro de la carpeta de grabaciones (para mandarlo como descarga). */
  fileName(id: string) {
    return `${id}.mp4`;
  }

  remove(id: string) {
    const meta = this.get(id);
    if (!meta) throw new RecordingError("No existe esa grabación", 404);
    if (meta.status === "recording" && this.#active.get(meta.email)?.meta.id === id) {
      throw new RecordingError("Primero detené la grabación", 409);
    }
    rmSync(this.#file(id), { force: true });
    rmSync(this.#metaFile(id), { force: true });
  }

  /** Borra las grabaciones más viejas que RECORDING_RETENTION_DAYS. */
  cleanup() {
    const limit = Date.now() - config.recordings.retentionDays * 24 * 60 * 60_000;
    let removed = 0;
    for (const meta of this.#readAll()) {
      if (meta.status !== "recording" && (meta.endedAt ?? meta.startedAt) < limit) {
        rmSync(this.#file(meta.id), { force: true });
        rmSync(this.#metaFile(meta.id), { force: true });
        removed++;
      }
    }
    // MP4 sueltos sin metadata (por ejemplo, de un corte a mitad del arranque).
    for (const f of readdirSync(this.dir)) {
      if (f.endsWith(".mp4") && !this.get(f.slice(0, -4)) && statSync(join(this.dir, f)).mtimeMs < limit) {
        rmSync(join(this.dir, f), { force: true });
        removed++;
      }
    }
    if (removed) console.log(`[recordings] ${removed} grabaciones vencidas borradas`);
  }

  #readAll(): RecordingMeta[] {
    const out: RecordingMeta[] = [];
    for (const f of readdirSync(this.dir)) {
      if (!f.endsWith(".json")) continue;
      const meta = this.get(f.slice(0, -5));
      if (meta) out.push(meta);
    }
    return out;
  }

  #save(meta: RecordingMeta) {
    const tmp = `${this.#metaFile(meta.id)}.tmp`;
    writeFileSync(tmp, JSON.stringify(meta, null, 2), { mode: 0o600 });
    renameSync(tmp, this.#metaFile(meta.id));
  }

  #size(id: string): number | null {
    try {
      return statSync(this.#file(id)).size;
    } catch {
      return null;
    }
  }

  #file(id: string) {
    return join(this.dir, `${id}.mp4`);
  }

  #metaFile(id: string) {
    return join(this.dir, `${id}.json`);
  }
}
