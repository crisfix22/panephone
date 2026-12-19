import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.js";
import { listAvds, type AvdModel } from "./avd-catalog.js";
import { adb, adbShell, sleep } from "./exec.js";

export type EmulatorStatus = "off" | "booting" | "ready" | "stopping";

interface RunningEmulator {
  avd: string;
  serial: string;
  status: Exclude<EmulatorStatus, "off">;
  /** true si lo encendió el lab (y por lo tanto lo puede apagar). */
  startedByLab: boolean;
  process?: ChildProcess;
  viewers: number;
  idleSince: number;
  error?: string;
}

export interface ModelView extends AvdModel {
  status: EmulatorStatus;
  serial: string | null;
  viewers: number;
  startedByLab: boolean;
  error: string | null;
}

export class EmulatorManagerError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
  }
}

const LOG_DIR = join(config.dataDir, "logs");

export class EmulatorManager {
  #running = new Map<string, RunningEmulator>();
  #lastErrors = new Map<string, string>();
  #idleTimer?: NodeJS.Timeout;

  #refreshTimer?: NodeJS.Timeout;

  start() {
    this.#idleTimer = setInterval(() => void this.#shutdownIdle(), 60_000);
    // Detecta emuladores que se cerraron o abrieron por fuera del lab.
    this.#refreshTimer = setInterval(() => void this.refresh().catch(() => {}), 5_000);
  }

  async dispose() {
    clearInterval(this.#idleTimer);
    clearInterval(this.#refreshTimer);
  }

  statusOf(avd: string): EmulatorStatus {
    return this.#running.get(avd)?.status ?? "off";
  }

  /** Sincroniza el estado con los emuladores que adb ve (incluidos los que abrió el usuario a mano). */
  async refresh(): Promise<void> {
    const out = await adb(["devices"]);
    const online = new Set(
      out
        .split(/\r?\n/)
        .slice(1)
        .map((l) => l.trim().split(/\s+/))
        .filter(([serial, state]) => serial?.startsWith("emulator-") && state === "device")
        .map(([serial]) => serial!),
    );

    // Emuladores que desaparecieron de adb.
    for (const [avd, emu] of this.#running) {
      if (emu.status === "ready" && !online.has(emu.serial)) this.#running.delete(avd);
    }

    // Emuladores online que todavía no conocemos (por ejemplo, abiertos desde Android Studio).
    const known = new Set([...this.#running.values()].map((e) => e.serial));
    for (const serial of online) {
      if (known.has(serial)) continue;
      const avd = await this.#avdNameOf(serial);
      if (!avd || this.#running.has(avd)) continue;
      this.#running.set(avd, { avd, serial, status: "ready", startedByLab: false, viewers: 0, idleSince: Date.now() });
    }
  }

  async listModels(): Promise<ModelView[]> {
    await this.refresh();
    const avds = await listAvds();
    return avds.map((m) => {
      const emu = this.#running.get(m.id);
      return {
        ...m,
        status: emu?.status ?? "off",
        serial: emu?.serial ?? null,
        viewers: emu?.viewers ?? 0,
        startedByLab: emu?.startedByLab ?? false,
        error: emu?.error ?? this.#lastErrors.get(m.id) ?? null,
      };
    });
  }

  /** Devuelve el serial de un emulador listo, o null si no está corriendo. */
  serialOf(avd: string): string | null {
    const emu = this.#running.get(avd);
    return emu?.status === "ready" ? emu.serial : null;
  }

  avdOfSerial(serial: string): string | null {
    for (const emu of this.#running.values()) if (emu.serial === serial) return emu.avd;
    return null;
  }

  /** Enciende el AVD si está apagado. No espera al boot: el estado se consulta con listModels(). */
  async ensureStarted(avd: string): Promise<ModelView["status"]> {
    await this.refresh();
    const existing = this.#running.get(avd);
    if (existing) return existing.status;

    const avds = await listAvds();
    if (!avds.some((m) => m.id === avd)) throw new EmulatorManagerError(`No existe el modelo "${avd}"`, 404);

    const active = [...this.#running.values()].filter((e) => e.status !== "stopping").length;
    if (active >= config.maxEmulators) {
      throw new EmulatorManagerError(
        `Ya hay ${active} emuladores encendidos (máximo ${config.maxEmulators}). Apagá uno o esperá a que se libere.`,
        409,
      );
    }

    const port = this.#freePort();
    const serial = `emulator-${port}`;
    const args = ["-avd", avd, "-port", String(port), "-no-snapshot-save", "-no-boot-anim", "-no-audio"];
    if (config.headless) args.push("-no-window");

    mkdirSync(LOG_DIR, { recursive: true });
    const log = createWriteStream(join(LOG_DIR, `emulator-${avd}.log`), { flags: "a" });
    log.write(`\n--- ${new Date().toISOString()} emulator ${args.join(" ")}\n`);

    const child = spawn(config.emulatorPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout?.pipe(log);
    child.stderr?.pipe(log);

    const emu: RunningEmulator = {
      avd,
      serial,
      status: "booting",
      startedByLab: true,
      process: child,
      viewers: 0,
      idleSince: Date.now(),
    };
    this.#running.set(avd, emu);
    this.#lastErrors.delete(avd);

    child.on("exit", (code) => {
      if (this.#running.get(avd) === emu) {
        this.#running.delete(avd);
        if (emu.status === "booting") this.#lastErrors.set(avd, `El emulador se cerró al arrancar (código ${code}). Revisá data/logs/emulator-${avd}.log`);
      }
    });

    void this.#waitForBoot(emu);
    return "booting";
  }

  async stop(avd: string): Promise<void> {
    const emu = this.#running.get(avd);
    if (!emu) return;
    if (!emu.startedByLab) {
      throw new EmulatorManagerError("Este emulador lo abrió otra persona o herramienta; el lab no lo apaga.", 409);
    }
    emu.status = "stopping";
    try {
      await adb(["-s", emu.serial, "emu", "kill"], 10_000);
    } catch {
      emu.process?.kill("SIGTERM");
    }
  }

  /** Opens the given package if it is installed. No-op when the package is unknown. */
  async launchApp(serial: string, packageName: string): Promise<boolean> {
    if (!packageName) return false;
    try {
      const path = await adbShell(serial, ["pm", "path", packageName]);
      if (!path.startsWith("package:")) return false;
      await adbShell(serial, ["monkey", "-p", packageName, "-c", "android.intent.category.LAUNCHER", "1"]);
      return true;
    } catch {
      return false;
    }
  }

  /** Clears app data and returns to the home screen. No-op when the package is unknown. */
  async resetApp(serial: string, packageName: string): Promise<void> {
    if (!packageName) return;
    await adbShell(serial, ["am", "force-stop", packageName]).catch(() => {});
    await adbShell(serial, ["pm", "clear", packageName]);
    await adbShell(serial, ["input", "keyevent", "KEYCODE_HOME"]).catch(() => {});
  }

  viewerJoined(serial: string) {
    const emu = this.#bySerial(serial);
    if (emu) emu.viewers++;
  }

  viewerLeft(serial: string) {
    const emu = this.#bySerial(serial);
    if (!emu) return;
    emu.viewers = Math.max(0, emu.viewers - 1);
    if (emu.viewers === 0) emu.idleSince = Date.now();
  }

  #bySerial(serial: string) {
    for (const emu of this.#running.values()) if (emu.serial === serial) return emu;
    return undefined;
  }

  async #waitForBoot(emu: RunningEmulator) {
    const deadline = Date.now() + config.bootTimeoutSeconds * 1000;
    while (Date.now() < deadline) {
      if (this.#running.get(emu.avd) !== emu) return; // se cerró mientras booteaba
      try {
        const booted = await adbShell(emu.serial, ["getprop", "sys.boot_completed"], 5_000);
        if (booted === "1") {
          emu.status = "ready";
          emu.idleSince = Date.now();
          return;
        }
      } catch {
        // adb todavía no ve el device: seguimos esperando.
      }
      await sleep(2_000);
    }
    this.#lastErrors.set(emu.avd, `No terminó de bootear en ${config.bootTimeoutSeconds}s`);
    await this.stop(emu.avd).catch(() => {});
  }

  async #avdNameOf(serial: string): Promise<string | null> {
    try {
      const prop = await adbShell(serial, ["getprop", "ro.boot.qemu.avd_name"], 5_000);
      if (prop) return prop;
    } catch {
      // Emuladores viejos no tienen la propiedad: probamos la consola.
    }
    try {
      const out = await adb(["-s", serial, "emu", "avd", "name"], 5_000);
      return out.split(/\r?\n/)[0]?.trim() || null;
    } catch {
      return null;
    }
  }

  #freePort(): number {
    const used = new Set([...this.#running.values()].map((e) => Number(e.serial.split("-")[1])));
    for (let port = 5554; port <= 5682; port += 2) if (!used.has(port)) return port;
    throw new EmulatorManagerError("No hay puertos libres para otro emulador", 503);
  }

  async #shutdownIdle() {
    const limitMs = config.idleShutdownMinutes * 60_000;
    for (const emu of this.#running.values()) {
      if (emu.startedByLab && emu.status === "ready" && emu.viewers === 0 && Date.now() - emu.idleSince > limitMs) {
        await this.stop(emu.avd).catch(() => {});
      }
    }
  }
}
