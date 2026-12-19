import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { config } from "../config.js";

const execFileAsync = promisify(execFile);

/** Corre `adb` con argumentos (sin shell, así no hay inyección de comandos). */
export async function adb(args: string[], timeoutMs = 30_000): Promise<string> {
  const { stdout } = await execFileAsync(config.adbPath, args, { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 });
  return stdout.trim();
}

export async function adbShell(serial: string, args: string[], timeoutMs = 30_000): Promise<string> {
  return adb(["-s", serial, "shell", ...args], timeoutMs);
}

export async function emulatorCli(args: string[], timeoutMs = 30_000): Promise<string> {
  const { stdout } = await execFileAsync(config.emulatorPath, args, { timeout: timeoutMs });
  return stdout.trim();
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
