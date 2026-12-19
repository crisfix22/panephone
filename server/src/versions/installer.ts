import { adb, adbShell } from "../android/exec.js";
import type { AppVersion } from "./version-store.js";

/** Un APK grande por adb puede tardar (140 MB ≈ 1 min con la máquina cargada). */
const INSTALL_TIMEOUT_MS = 10 * 60_000;

/** sha256 del APK de ese package instalado en el emulador, o null si no está instalada. */
export async function installedSha256(serial: string, packageName: string): Promise<string | null> {
  const out = await adbShell(serial, ["pm", "path", packageName]).catch(() => "");
  const path = out
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("package:") && l.endsWith("/base.apk"))
    ?.slice("package:".length);
  if (!path) return null;
  const sum = await adbShell(serial, ["sha256sum", path], 60_000).catch(() => "");
  return /^[0-9a-f]{64}/.exec(sum)?.[0] ?? null;
}

const errorText = (err: unknown) => {
  const e = err as { stdout?: string; stderr?: string; message?: string };
  return `${e.stdout ?? ""}\n${e.stderr ?? ""}\n${e.message ?? ""}`;
};

/**
 * Deja instalada esa versión en el emulador. Si ya está (mismo sha256), no hace nada.
 * Permite volver a una versión anterior (-d) y, si la firma no coincide, desinstala e instala.
 * Devuelve true si instaló.
 */
export async function ensureInstalled(serial: string, version: AppVersion, apkPath: string): Promise<boolean> {
  if ((await installedSha256(serial, version.packageName)) === version.sha256) return false;

  const install = () => adb(["-s", serial, "install", "-r", "-d", apkPath], INSTALL_TIMEOUT_MS);
  try {
    await install();
  } catch (err) {
    const text = errorText(err);
    // Firma distinta (otro keystore) o versionCode incompatible: hay que desinstalar primero.
    if (/INSTALL_FAILED_UPDATE_INCOMPATIBLE|INSTALL_FAILED_VERSION_DOWNGRADE|signatures do not match/i.test(text)) {
      await adb(["-s", serial, "uninstall", version.packageName], 60_000).catch(() => "");
      try {
        await install();
      } catch (err2) {
        throw new Error(`No se pudo instalar ${version.name}: ${failureCode(errorText(err2))}`);
      }
    } else {
      throw new Error(`No se pudo instalar ${version.name}: ${failureCode(text)}`);
    }
  }

  if ((await installedSha256(serial, version.packageName)) !== version.sha256) {
    throw new Error(`Se instaló, pero el emulador no tiene ${version.name}`);
  }
  return true;
}

/** "INSTALL_FAILED_…" si aparece; si no, la primera línea con algo. */
function failureCode(text: string) {
  return (
    /INSTALL_[A-Z_]+(: [^\n\]]+)?/.exec(text)?.[0] ??
    text
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) ??
    "error desconocido"
  );
}
