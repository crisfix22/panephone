import "dotenv/config";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveSdkRoot, sdkBinary } from "./android/sdk-path.js";

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined || raw === "" ? fallback : Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} debe ser un número (vale "${raw}")`);
  return value;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return raw === "1" || raw.toLowerCase() === "true";
}

/** server/data: DB, logs y grabaciones (ignorado por git). */
const dataDir = process.env.DATA_DIR || join(dirname(fileURLToPath(import.meta.url)), "..", "data");

const sdkRoot = resolveSdkRoot();

export const config = {
  port: num("PORT", 4300),
  dataDir,
  /** SQLite del lab (usuarios, sesiones, audit, métricas). */
  dbPath: process.env.DB_PATH || join(dataDir, "lab.sqlite"),
  /** Solo para migrar una vez desde el store viejo; después queda como `.migrated`. */
  usersFile: join(dataDir, "users.json"),
  host: process.env.HOST || "127.0.0.1",
  sdkRoot,
  adbPath: join(sdkRoot, "platform-tools", sdkBinary("adb")),
  emulatorPath: join(sdkRoot, "emulator", sdkBinary("emulator")),
  avdHome: process.env.ANDROID_AVD_HOME || join(homedir(), ".android", "avd"),
  /**
   * Optional package to open and reset. Empty = use the package of the uploaded APK.
   * When set, uploaded APKs must match this package.
   */
  appPackage: (process.env.APP_PACKAGE || "").trim(),
  /** Máximo de emuladores encendidos a la vez (cada uno consume 2–4 GB de RAM). */
  maxEmulators: num("MAX_EMULATORS", 2),
  /** Si es true, los emuladores que enciende el lab corren sin ventana. */
  headless: bool("EMULATOR_HEADLESS", true),
  /** Minutos sin nadie mirando antes de apagar un emulador que encendió el lab. */
  idleShutdownMinutes: num("IDLE_SHUTDOWN_MINUTES", 15),
  /** Segundos máximos de espera para que un emulador termine de bootear. */
  bootTimeoutSeconds: num("BOOT_TIMEOUT_SECONDS", 180),
  session: {
    /** Minutos sin tocar la pantalla antes de liberar el emulador. */
    idleMinutes: num("SESSION_IDLE_MINUTES", 3),
    /** Duración máxima de una sesión (se cierra aunque haya actividad). */
    maxMinutes: num("SESSION_MAX_MINUTES", 30),
    /** Horas que dura el login en el browser. */
    loginHours: num("LOGIN_HOURS", 12),
    /** Si es true, al liberar un emulador se borran los datos de la app (logout, caché, permisos). */
    resetAppOnRelease: bool("RESET_APP_ON_RELEASE", true),
    /** Cookie solo por HTTPS. "auto" = según el request (ngrok/HTTPS sí, localhost no). */
    cookieSecure: (process.env.COOKIE_SECURE || "auto") as "auto" | "true" | "false",
  },
  /** Dominio de mail aceptado al crear usuarios desde el admin (vacío = cualquiera). */
  userEmailDomain: (process.env.USER_EMAIL_DOMAIN ?? "").replace(/^@/, "").trim().toLowerCase(),
  versions: {
    dir: join(dataDir, "apks"),
    /** Tamaño máximo de un APK subido. */
    maxUploadMb: num("APK_MAX_MB", 500),
    /** aapt2 para leer los APKs. Vacío = el de la versión más nueva de build-tools. */
    aapt2Path: process.env.AAPT2_PATH || "",
    /** Debug APKs are accepted by default. Set ALLOW_DEBUG_APKS=false to reject them. */
    allowDebug: bool("ALLOW_DEBUG_APKS", true),
  },
  recordings: {
    dir: join(dataDir, "recordings"),
    /** Días que se guardan las grabaciones antes de borrarlas solas. */
    retentionDays: num("RECORDING_RETENTION_DAYS", 7),
    /** Duración máxima de una grabación. */
    maxMinutes: num("RECORDING_MAX_MINUTES", 30),
  },
  ngrok: {
    /** Se activa con `--ngrok` o NGROK=true. */
    enabled: process.argv.includes("--ngrok") || bool("NGROK", false),
    path: process.env.NGROK_PATH || "ngrok",
    /** Fixed ngrok domain, for example https://panephone.ngrok.app. Empty = a random URL. */
    url: process.env.NGROK_URL || "",
    /**
     * If set, ngrok asks for NGROK_OAUTH_PROVIDER login before the lab and only
     * lets through emails on that domain.
     */
    allowEmailDomain: (process.env.NGROK_ALLOW_EMAIL_DOMAIN || "").replace(/^@/, "").trim().toLowerCase(),
    oauthProvider: process.env.NGROK_OAUTH_PROVIDER || "microsoft",
  },
  scrcpy: {
    maxFps: num("STREAM_MAX_FPS", 60),
    bitRate: num("STREAM_BITRATE", 8_000_000),
    /** 0 = resolución nativa del emulador. */
    maxSize: num("STREAM_MAX_SIZE", 0),
  },
} as const;
