import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { EmulatorManager } from "../android/emulator-manager.js";
import type { PublicUser } from "../auth/users.js";
import { config } from "../config.js";
import { resolveAppPackage } from "../versions/app-target.js";

/**
 * Un lease es el derecho exclusivo de un usuario a usar un emulador.
 * - Un usuario tiene como máximo un lease (o un lugar en una cola) a la vez.
 * - Un emulador tiene como máximo un lease.
 * - Si el modelo está ocupado, el usuario entra a la cola de ese modelo.
 */
export interface Lease {
  id: string;
  avd: string;
  email: string;
  name: string;
  /** booting: esperando que el emulador termine de encender. */
  state: "booting" | "active";
  createdAt: number;
  /** Cuándo pasó a active (desde ahí corre el tiempo máximo). */
  startedAt: number | null;
  lastInputAt: number;
  /** Versión de la app elegida (null = la que tenga instalada el emulador). */
  versionId: string | null;
  /** Qué se está haciendo antes de abrir la app ("Instalando …"), o null. */
  preparing: string | null;
  /** Por qué no se pudo preparar la app (por ejemplo, falló la instalación). */
  prepareError: string | null;
}

/** Prepara la app antes de abrirla (instalar la versión elegida). Lo define index.ts. */
export type PrepareHook = (
  lease: Lease,
  serial: string,
  opts: { clearData: boolean; status: (message: string) => void },
) => Promise<void>;

export interface QueueEntry {
  email: string;
  name: string;
  avd: string;
  versionId: string | null;
  joinedAt: number;
  /** Último poll del browser: si deja de preguntar, lo sacamos de la cola. */
  lastSeenAt: number;
}

export type MyState =
  | { state: "none" }
  | { state: "queued"; avd: string; position: number; queueLength: number }
  | {
      state: "booting" | "active";
      leaseId: string;
      avd: string;
      /** Momento (epoch ms) en que se libera si nadie toca la pantalla. */
      idleDeadline: number | null;
      /** Momento (epoch ms) en que termina sí o sí. */
      hardDeadline: number | null;
      versionId: string | null;
      preparing: string | null;
      prepareError: string | null;
    };

export type ReleaseReason = "user" | "idle" | "max-duration" | "admin" | "emulator-gone" | "logout";

export const RELEASE_MESSAGES: Record<ReleaseReason, string> = {
  user: "Terminaste la sesión.",
  idle: `La sesión se cerró por inactividad (${config.session.idleMinutes} min sin usar la pantalla).`,
  "max-duration": `La sesión llegó al máximo de ${config.session.maxMinutes} minutos.`,
  admin: "Un administrador cerró tu sesión.",
  "emulator-gone": "El emulador se apagó.",
  logout: "Cerraste sesión.",
};

export class LeaseError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
  }
}

/** Si el browser no pregunta por su lugar en la cola en este tiempo, lo sacamos. */
const QUEUE_STALE_MS = 30_000;
/** Un lease en booting que no termina en este tiempo se cancela. */
const BOOT_GRACE_MS = (config.bootTimeoutSeconds + 30) * 1000;

export class LeaseManager extends EventEmitter<{
  /** Se liberó un lease: el WebSocket de ese lease se tiene que cerrar con este motivo. */
  released: [lease: Lease, reason: ReleaseReason];
}> {
  #leases = new Map<string, Lease>(); // por avd
  #queues = new Map<string, QueueEntry[]>(); // por avd
  #timer?: NodeJS.Timeout;
  prepare?: PrepareHook;

  constructor(private readonly emulators: EmulatorManager) {
    super();
  }

  start() {
    this.#timer = setInterval(() => void this.tick(), 3_000);
  }

  stop() {
    clearInterval(this.#timer);
  }

  // ---------- Consultas ----------

  leaseOf(email: string): Lease | undefined {
    for (const lease of this.#leases.values()) if (lease.email === email) return lease;
    return undefined;
  }

  leaseFor(avd: string): Lease | undefined {
    return this.#leases.get(avd);
  }

  get leases(): Lease[] {
    return [...this.#leases.values()];
  }

  queueOf(avd: string): readonly QueueEntry[] {
    return this.#queues.get(avd) ?? [];
  }

  /** Estado del usuario. También sirve de heartbeat para su lugar en la cola. */
  stateOf(email: string): MyState {
    const lease = this.leaseOf(email);
    if (lease) {
      const active = lease.state === "active" && lease.startedAt !== null;
      return {
        state: lease.state,
        leaseId: lease.id,
        avd: lease.avd,
        idleDeadline: active ? lease.lastInputAt + config.session.idleMinutes * 60_000 : null,
        hardDeadline: active ? lease.startedAt! + config.session.maxMinutes * 60_000 : null,
        versionId: lease.versionId,
        preparing: lease.preparing,
        prepareError: lease.prepareError,
      };
    }
    for (const [avd, queue] of this.#queues) {
      const index = queue.findIndex((q) => q.email === email);
      if (index >= 0) {
        queue[index]!.lastSeenAt = Date.now();
        return { state: "queued", avd, position: index + 1, queueLength: queue.length };
      }
    }
    return { state: "none" };
  }

  // ---------- Acciones ----------

  /** Pide un emulador. Si está libre lo toma (encendiéndolo si hace falta); si no, entra a la cola. */
  async claim(user: PublicUser, avd: string, versionId: string | null = null): Promise<MyState> {
    const current = this.leaseOf(user.email);
    if (current && current.avd !== avd) {
      throw new LeaseError(`Ya tenés una sesión abierta en otro modelo (${current.avd}). Terminala primero.`, 409);
    }
    if (current) return this.stateOf(user.email);

    this.#leaveQueues(user.email, avd);
    const queue = this.#queue(avd);
    const occupied = this.#leases.has(avd);
    const firstInLine = queue.length === 0 || queue[0]!.email === user.email;

    if (!occupied && firstInLine) {
      // Si el modelo no existe o no hay lugar para encenderlo, esto tira error y el usuario no queda en nada.
      await this.emulators.ensureStarted(avd);
      this.#removeFromQueue(avd, user.email);
      this.#createLease({ ...user, versionId }, avd);
    } else if (!queue.some((q) => q.email === user.email)) {
      queue.push({ email: user.email, name: user.name, avd, versionId, joinedAt: Date.now(), lastSeenAt: Date.now() });
    }
    await this.tick();
    return this.stateOf(user.email);
  }

  /**
   * Cambia la versión de la app en la sesión de esa persona: instala la elegida, borra los datos
   * de la app (así arranca limpia con esa versión) y la abre.
   */
  switchVersion(email: string, versionId: string): MyState {
    const lease = this.leaseOf(email);
    if (!lease || lease.state !== "active") throw new LeaseError("Necesitás un emulador en uso", 409);
    if (lease.preparing) throw new LeaseError("Esperá a que termine la instalación en curso", 409);
    lease.versionId = versionId;
    void this.#startApp(lease, true);
    return this.stateOf(email);
  }

  /** Instala (si hace falta) la versión del lease y abre la app. */
  async #startApp(lease: Lease, clearData: boolean) {
    const serial = this.emulators.serialOf(lease.avd);
    if (!serial) return;
    lease.preparing = "Preparando la app…";
    lease.prepareError = null;
    try {
      await this.prepare?.(lease, serial, { clearData, status: (m) => (lease.preparing = m) });
      if (this.#leases.get(lease.avd) !== lease) return; // terminó la sesión mientras instalaba
      lease.preparing = "Abriendo la app…";
      await this.emulators.launchApp(serial, resolveAppPackage(lease.versionId));
    } catch (err) {
      lease.prepareError = (err as Error).message;
    } finally {
      lease.preparing = null;
      // La instalación no cuenta como inactividad.
      lease.lastInputAt = Date.now();
    }
  }

  /** Registra actividad (toques, teclas) para el timeout por inactividad. */
  touch(leaseId: string) {
    for (const lease of this.#leases.values()) {
      if (lease.id === leaseId) {
        lease.lastInputAt = Date.now();
        return;
      }
    }
  }

  /** Sale de la cola o libera el emulador. */
  async leave(email: string, reason: ReleaseReason = "user") {
    this.#leaveQueues(email);
    const lease = this.leaseOf(email);
    if (lease) await this.release(lease.avd, reason);
  }

  async release(avd: string, reason: ReleaseReason) {
    await this.#release(avd, reason);
    void this.tick();
  }

  async #release(avd: string, reason: ReleaseReason) {
    const lease = this.#leases.get(avd);
    if (!lease) return;
    this.#leases.delete(avd);
    this.emit("released", lease, reason);

    if (config.session.resetAppOnRelease && reason !== "emulator-gone") {
      const serial = this.emulators.serialOf(avd);
      if (serial) await this.emulators.resetApp(serial, resolveAppPackage(lease.versionId)).catch(() => {});
    }
  }

  // ---------- Loop ----------

  #ticking = false;
  #tickAgain = false;

  /** Revisa timeouts y colas. Serializado: si ya está corriendo, se repite al terminar. */
  async tick() {
    if (this.#ticking) {
      this.#tickAgain = true;
      return;
    }
    this.#ticking = true;
    try {
      do {
        this.#tickAgain = false;
        await this.#tick();
      } while (this.#tickAgain);
    } finally {
      this.#ticking = false;
    }
  }

  async #tick() {
    const now = Date.now();

    for (const lease of [...this.#leases.values()]) {
      const status = this.emulators.statusOf(lease.avd);

      if (lease.state === "booting") {
        if (status === "ready") {
          lease.state = "active";
          lease.startedAt = now;
          lease.lastInputAt = now;
          void this.#startApp(lease, false);
        } else if (status === "off" || now - lease.createdAt > BOOT_GRACE_MS) {
          await this.#release(lease.avd, "emulator-gone");
        }
        continue;
      }

      if (status === "off") {
        await this.#release(lease.avd, "emulator-gone");
      } else if (lease.preparing) {
        // Instalando: no cuenta para inactividad.
      } else if (now - lease.lastInputAt > config.session.idleMinutes * 60_000) {
        await this.#release(lease.avd, "idle");
      } else if (lease.startedAt && now - lease.startedAt > config.session.maxMinutes * 60_000) {
        await this.#release(lease.avd, "max-duration");
      }
    }

    // Colas: sacamos a los que cerraron el browser y le damos el emulador al siguiente.
    for (const [avd, queue] of this.#queues) {
      const alive = queue.filter((q) => now - q.lastSeenAt < QUEUE_STALE_MS);
      this.#queues.set(avd, alive);
      if (alive.length === 0 || this.#leases.has(avd)) continue;
      const next = alive[0]!;
      try {
        await this.emulators.ensureStarted(avd);
        alive.shift();
        this.#createLease(next, avd);
      } catch {
        // No hay lugar para encenderlo todavía: el siguiente sigue esperando.
      }
    }
  }

  #createLease(user: Pick<PublicUser, "email" | "name"> & { versionId: string | null }, avd: string) {
    const now = Date.now();
    const ready = this.emulators.statusOf(avd) === "ready";
    const lease: Lease = {
      id: randomUUID(),
      avd,
      email: user.email,
      name: user.name,
      state: ready ? "active" : "booting",
      createdAt: now,
      startedAt: ready ? now : null,
      lastInputAt: now,
      versionId: user.versionId,
      preparing: null,
      prepareError: null,
    };
    this.#leases.set(avd, lease);
    if (ready) void this.#startApp(lease, false);
  }

  /** Saca a alguien de la fila de un modelo (admin). Devuelve false si no estaba. */
  removeFromQueue(avd: string, email: string): boolean {
    const was = this.queueOf(avd).some((q) => q.email === email);
    this.#removeFromQueue(avd, email);
    if (was) void this.tick();
    return was;
  }

  #queue(avd: string): QueueEntry[] {
    let queue = this.#queues.get(avd);
    if (!queue) this.#queues.set(avd, (queue = []));
    return queue;
  }

  #removeFromQueue(avd: string, email: string) {
    const queue = this.#queues.get(avd);
    if (queue) this.#queues.set(avd, queue.filter((q) => q.email !== email));
  }

  #leaveQueues(email: string, except?: string) {
    for (const avd of this.#queues.keys()) if (avd !== except) this.#removeFromQueue(avd, email);
  }
}
