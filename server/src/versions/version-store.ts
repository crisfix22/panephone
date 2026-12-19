import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { PublicUser } from "../auth/users.js";
import { config } from "../config.js";
import { readApk, supportsAbi, type ApkInfo } from "./apk-info.js";
import { apkPolicyError } from "./apk-policy.js";

export interface AppVersion extends ApkInfo {
  id: string;
  /** Nombre que le pone quien la sube, por ejemplo "5.0.0 QA – fix login". */
  name: string;
  notes: string;
  sha256: string;
  bytes: number;
  uploadedAt: number;
  uploadedBy: { email: string; name: string };
}

export class VersionError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
  }
}

const ID_RE = /^[0-9a-f-]{36}$/;

/**
 * Versiones de la app (APKs) en data/apks: <id>.apk + <id>.json, y current.json con la vigente.
 * Los APKs no se descargan desde el lab: solo se instalan en los emuladores.
 */
export class VersionStore {
  readonly dir = config.versions.dir;

  constructor() {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    // Restos de una subida cortada.
    for (const f of readdirSync(this.dir)) if (f.startsWith("upload-")) rmSync(join(this.dir, f), { force: true });
  }

  list(): AppVersion[] {
    return readdirSync(this.dir)
      .filter((f) => f.endsWith(".json") && f !== "current.json")
      .map((f) => this.get(f.slice(0, -5)))
      .filter((v): v is AppVersion => v !== null)
      .sort((a, b) => b.uploadedAt - a.uploadedAt);
  }

  get(id: string): AppVersion | null {
    if (!ID_RE.test(id)) return null;
    try {
      return JSON.parse(readFileSync(this.#metaFile(id), "utf8")) as AppVersion;
    } catch {
      return null;
    }
  }

  currentId(): string | null {
    try {
      const { id } = JSON.parse(readFileSync(join(this.dir, "current.json"), "utf8")) as { id: string };
      return this.get(id) ? id : null;
    } catch {
      return null;
    }
  }

  current(): AppVersion | null {
    const id = this.currentId();
    return id ? this.get(id) : null;
  }

  apkPath(id: string) {
    return join(this.dir, `${id}.apk`);
  }

  /**
 * Guarda un APK subido. Valida el package (si APP_PACKAGE está definido), debug (si ALLOW_DEBUG_APKS=false)
 * y que corra en algún emulador del lab. La primera versión que se sube queda como vigente.
   */
  async add(
    stream: Readable,
    meta: { name: string; notes: string; uploadedBy: PublicUser; emulatorAbis: string[] },
    isTruncated: () => boolean,
  ): Promise<AppVersion> {
    const id = randomUUID();
    const tmp = join(this.dir, `upload-${id}.apk`);
    const hash = createHash("sha256");
    let bytes = 0;
    stream.on("data", (chunk: Buffer) => {
      hash.update(chunk);
      bytes += chunk.length;
    });

    try {
      await pipeline(stream, createWriteStream(tmp, { mode: 0o600 }));
      if (isTruncated()) {
        throw new VersionError(`El APK supera el máximo de ${config.versions.maxUploadMb} MB (APK_MAX_MB)`, 413);
      }
      if (bytes === 0) throw new VersionError("El archivo está vacío", 400);

      const sha256 = hash.digest("hex");
      const duplicate = this.list().find((v) => v.sha256 === sha256);
      if (duplicate) throw new VersionError(`Ese APK ya está subido como "${duplicate.name}"`, 409);

      const info = await readApk(tmp).catch((err: Error) => {
        throw new VersionError(err.message, 400);
      });
      const policyError = apkPolicyError(info, {
        expectedPackage: config.appPackage,
        allowDebug: config.versions.allowDebug,
      });
      if (policyError) throw new VersionError(policyError, 400);
      const abis = [...new Set(meta.emulatorAbis)];
      if (abis.length > 0 && !abis.some((abi) => supportsAbi(info.abis, abi))) {
        throw new VersionError(
          `El APK trae código para ${info.abis.join(", ")} y los emuladores del lab son ${abis.join(", ")}`,
          400,
        );
      }

      const version: AppVersion = {
        ...info,
        id,
        name: meta.name.trim() || `${info.versionName} (${info.versionCode})`,
        notes: meta.notes.trim(),
        sha256,
        bytes,
        uploadedAt: Date.now(),
        uploadedBy: { email: meta.uploadedBy.email, name: meta.uploadedBy.name },
      };
      renameSync(tmp, this.apkPath(id));
      this.#save(version);
      if (!this.currentId()) this.setCurrent(id);
      return version;
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  update(id: string, patch: { name?: string; notes?: string }): AppVersion {
    const version = this.get(id);
    if (!version) throw new VersionError("No existe esa versión", 404);
    if (patch.name !== undefined) {
      if (!patch.name.trim()) throw new VersionError("El nombre no puede quedar vacío", 400);
      version.name = patch.name.trim().slice(0, 80);
    }
    if (patch.notes !== undefined) version.notes = patch.notes.trim().slice(0, 1000);
    this.#save(version);
    return version;
  }

  setCurrent(id: string) {
    if (!this.get(id)) throw new VersionError("No existe esa versión", 404);
    writeFileSync(join(this.dir, "current.json"), JSON.stringify({ id }), { mode: 0o600 });
  }

  remove(id: string) {
    if (!this.get(id)) throw new VersionError("No existe esa versión", 404);
    if (this.currentId() === id) throw new VersionError("Es la versión vigente: marcá otra como vigente antes de borrarla", 409);
    rmSync(this.apkPath(id), { force: true });
    rmSync(this.#metaFile(id), { force: true });
  }

  #save(version: AppVersion) {
    const tmp = `${this.#metaFile(version.id)}.tmp`;
    writeFileSync(tmp, JSON.stringify(version, null, 2), { mode: 0o600 });
    renameSync(tmp, this.#metaFile(version.id));
  }

  #metaFile(id: string) {
    return join(this.dir, `${id}.json`);
  }

  exists(id: string) {
    return existsSync(this.apkPath(id));
  }
}
