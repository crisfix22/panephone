import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../config.js";
import { emulatorCli } from "./exec.js";

/** Un modelo de emulador (AVD) instalado en esta máquina. */
export interface AvdModel {
  /** Nombre del AVD, el que se pasa a `emulator -avd`. */
  id: string;
  displayName: string;
  manufacturer: string | null;
  width: number | null;
  height: number | null;
  density: number | null;
  apiLevel: string | null;
  androidVersion: string | null;
  abi: string | null;
  ramMb: number | null;
}

const ANDROID_VERSIONS: Record<string, string> = {
  "37": "17",
  "36": "16",
  "35": "15",
  "34": "14",
  "33": "13",
  "32": "12L",
  "31": "12",
  "30": "11",
  "29": "10",
  "28": "9",
  "27": "8.1",
  "26": "8.0",
};

function parseIni(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const idx = line.indexOf("=");
    if (idx <= 0 || line.trimStart().startsWith("#")) continue;
    out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return out;
}

const toInt = (value: string | undefined) => {
  const n = value ? parseInt(value, 10) : NaN;
  return Number.isFinite(n) ? n : null;
};

async function readAvd(id: string): Promise<AvdModel> {
  let ini: Record<string, string> = {};
  let cfg: Record<string, string> = {};
  try {
    ini = parseIni(await readFile(join(config.avdHome, `${id}.ini`), "utf8"));
    const dir = ini.path || join(config.avdHome, `${id}.avd`);
    cfg = parseIni(await readFile(join(dir, "config.ini"), "utf8"));
  } catch {
    // AVD sin config legible: se lista igual, con datos mínimos.
  }

  // target=android-36.1 → "36.1"; el major define la versión de Android.
  const apiLevel = (ini.target || cfg["image.sysdir.1"] || "").match(/android-([\d.]+)/)?.[1] ?? null;
  const major = apiLevel?.split(".")[0];
  const manufacturer = cfg["hw.device.manufacturer"];

  return {
    id,
    displayName: cfg["avd.ini.displayname"] || cfg["hw.device.name"] || id.replace(/_/g, " "),
    manufacturer: manufacturer && manufacturer !== "User" ? manufacturer : null,
    width: toInt(cfg["hw.lcd.width"]),
    height: toInt(cfg["hw.lcd.height"]),
    density: toInt(cfg["hw.lcd.density"]),
    apiLevel,
    androidVersion: major ? (ANDROID_VERSIONS[major] ?? null) : null,
    abi: cfg["abi.type"] || null,
    ramMb: toInt(cfg["hw.ramSize"]),
  };
}

/** Lista los AVDs que el emulador reconoce (`emulator -list-avds`), con sus datos de pantalla. */
export async function listAvds(): Promise<AvdModel[]> {
  const out = await emulatorCli(["-list-avds"]);
  const ids = out
    .split(/\r?\n/)
    .map((l) => l.trim())
    // El emulador a veces imprime avisos (INFO/WARNING) en stdout antes de la lista.
    .filter((l) => l && !/^(INFO|WARNING|ERROR)\b/.test(l) && !l.includes(" "));
  return Promise.all(ids.map(readAvd));
}
