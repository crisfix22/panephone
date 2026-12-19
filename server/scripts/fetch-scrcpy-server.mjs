// Descarga el scrcpy-server oficial (Genymobile) y verifica su SHA-256.
// La versión tiene que coincidir con la que soporta @yume-chan/scrcpy (AdbScrcpyOptionsLatest).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const SCRCPY_VERSION = "3.3.3";
const SHA256 = "7e70323ba7f259649dd4acce97ac4fefbae8102b2c6d91e2e7be613fd5354be0";
const URL = `https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY_VERSION}/scrcpy-server-v${SCRCPY_VERSION}`;

const target = join(dirname(fileURLToPath(import.meta.url)), "..", "vendor", `scrcpy-server-v${SCRCPY_VERSION}`);
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

if (existsSync(target) && sha(readFileSync(target)) === SHA256) {
  console.log(`scrcpy-server v${SCRCPY_VERSION} ya está en vendor/`);
  process.exit(0);
}

console.log(`Descargando scrcpy-server v${SCRCPY_VERSION}...`);
const res = await fetch(URL);
if (!res.ok) throw new Error(`Descarga falló: HTTP ${res.status}`);
const buf = Buffer.from(await res.arrayBuffer());
if (sha(buf) !== SHA256) throw new Error("El SHA-256 no coincide: archivo descartado");
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, buf);
console.log(`OK: ${target}`);
