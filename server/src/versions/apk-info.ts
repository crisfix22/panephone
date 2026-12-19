import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { config } from "../config.js";

const execFileAsync = promisify(execFile);

export interface ApkInfo {
  packageName: string;
  versionName: string;
  versionCode: string;
  label: string | null;
  /** true = build debug (necesita Metro). */
  debuggable: boolean;
  /** ABIs con código nativo. Vacío = solo Java/Kotlin (corre en cualquier emulador). */
  abis: string[];
  minSdk: number | null;
}

/** aapt2 de AAPT2_PATH o de la versión más nueva de build-tools del SDK. */
function aapt2Path(): string {
  if (config.versions.aapt2Path) return config.versions.aapt2Path;
  const dir = join(config.sdkRoot, "build-tools");
  const versions = existsSync(dir)
    ? readdirSync(dir)
        .filter((v) => existsSync(join(dir, v, "aapt2")))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    : [];
  if (!versions[0]) {
    throw new Error("No se encontró aapt2: instalá build-tools del SDK de Android (o definí AAPT2_PATH)");
  }
  return join(dir, versions[0], "aapt2");
}

const quoted = (line: string, key: string) => new RegExp(`${key}='([^']*)'`).exec(line)?.[1] ?? null;

/** Lee los datos de un APK con `aapt2 dump badging`. */
export async function readApk(file: string): Promise<ApkInfo> {
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(aapt2Path(), ["dump", "badging", file], {
      timeout: 60_000,
      maxBuffer: 32 * 1024 * 1024,
    }));
  } catch (err) {
    const message = (err as { stderr?: string }).stderr || (err as Error).message;
    // aapt2 antepone la ruta del archivo: no hace falta mostrarla.
    const detail = (message.split("\n")[0] ?? "").replace(/^.*?: error: /, "").trim();
    throw new Error(`No es un APK válido (${detail})`);
  }

  const lines = stdout.split("\n");
  const pkg = lines.find((l) => l.startsWith("package:"));
  if (!pkg) throw new Error("No es un APK válido (no tiene paquete)");
  const native = lines.find((l) => l.startsWith("native-code:"));
  const sdk = lines.find((l) => l.startsWith("minSdkVersion:") || l.startsWith("sdkVersion:"));
  const label = lines.find((l) => l.startsWith("application-label:"));

  return {
    packageName: quoted(pkg, "name") ?? "",
    versionName: quoted(pkg, "versionName") ?? "",
    versionCode: quoted(pkg, "versionCode") ?? "",
    label: label ? (/'([^']*)'/.exec(label)?.[1] ?? null) : null,
    debuggable: lines.some((l) => l.trim() === "application-debuggable"),
    abis: native ? [...native.matchAll(/'([^']+)'/g)].map((m) => m[1]!) : [],
    minSdk: sdk ? Number(/'(\d+)'/.exec(sdk)?.[1]) || null : null,
  };
}

/** ¿El APK corre en un emulador con esta ABI? (sin código nativo corre en cualquiera) */
export const supportsAbi = (apkAbis: string[], abi: string | null) =>
  apkAbis.length === 0 || abi === null || apkAbis.includes(abi);
