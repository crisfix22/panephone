import { spawn, type ChildProcess } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { config } from "../config.js";

/** Errores comunes de ngrok → qué hacer. */
const HINTS: Record<string, string> = {
  ERR_NGROK_4018: "ngrok no tiene authtoken. Corré: ngrok config add-authtoken <tu-token> (lo sacás de dashboard.ngrok.com).",
  ERR_NGROK_105: "El authtoken de ngrok es inválido. Revisalo con: ngrok config check",
  ERR_NGROK_108: "Ya hay otro ngrok abierto con esta cuenta. Cerralo (o usá un plan que permita varios).",
  ERR_NGROK_334: "Ese NGROK_URL ya está en uso por otro túnel.",
  ERR_NGROK_15002: "Ese NGROK_URL no es tuyo o tu plan no lo permite.",
};

export interface Tunnel {
  url: string;
  close(): void;
  /** Se llama si ngrok se cierra solo. */
  onExit?: (reason: string) => void;
}

/**
 * Traffic policy de ngrok: login con el proveedor (Microsoft por defecto) y solo emails del dominio.
 * Se escribe en JSON (ngrok también lo acepta) en data/ngrok-policy.json.
 */
function writePolicy(domain: string, provider: string): string {
  const policy = {
    on_http_request: [
      { actions: [{ type: "oauth", config: { provider } }] },
      {
        expressions: [`!actions.ngrok.oauth.identity.email.endsWith('@${domain}')`],
        actions: [{ type: "deny", config: { status_code: 403 } }],
      },
    ],
  };
  const file = join(config.dataDir, "ngrok-policy.json");
  writeFileSync(file, JSON.stringify(policy, null, 2), { mode: 0o600 });
  return file;
}

/** Abre un túnel ngrok hacia el puerto local y devuelve el link público. */
export function startNgrok(port: number): Promise<Tunnel> {
  const args = ["http", `http://127.0.0.1:${port}`, "--log", "stdout", "--log-format", "json"];
  if (config.ngrok.url) args.push("--url", config.ngrok.url);
  if (config.ngrok.allowEmailDomain) {
    args.push("--traffic-policy-file", writePolicy(config.ngrok.allowEmailDomain, config.ngrok.oauthProvider));
  }

  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn(config.ngrok.path, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      reject(err);
      return;
    }

    let settled = false;
    let lastError = "";
    const tunnel: Tunnel = { url: "", close: () => child.kill("SIGTERM") };

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGTERM");
      const code = /ERR_NGROK_\d+/.exec(message)?.[0];
      reject(new Error(code && HINTS[code] ? `${HINTS[code]}\n(${message.trim()})` : message.trim()));
    };

    const timer = setTimeout(() => fail(lastError || "ngrok no devolvió un link en 30 s"), 30_000);

    child.on("error", (err: NodeJS.ErrnoException) =>
      fail(err.code === "ENOENT" ? "No se encontró ngrok. Instalalo (brew install ngrok) o definí NGROK_PATH." : err.message),
    );
    // "close" (no "exit"): espera a que se lea todo stdout, donde viene el error de ngrok.
    child.on("close", (code) => {
      const reason = lastError || `ngrok terminó (código ${code})`;
      if (!settled) fail(reason);
      else tunnel.onExit?.(reason);
    });

    createInterface({ input: child.stderr! }).on("line", (line) => {
      if (line.trim()) lastError = line;
    });
    createInterface({ input: child.stdout! }).on("line", (line) => {
      let entry: Record<string, unknown>;
      try {
        entry = JSON.parse(line);
      } catch {
        if (line.includes("ERR_NGROK_")) lastError = line;
        return;
      }
      if (entry.lvl === "eror" || entry.lvl === "crit") {
        lastError = String(entry.err ?? entry.msg ?? line);
      }
      const url = typeof entry.url === "string" ? entry.url : null;
      if (!settled && url?.startsWith("https://")) {
        settled = true;
        clearTimeout(timer);
        tunnel.url = url;
        resolve(tunnel);
      }
    });
  });
}
