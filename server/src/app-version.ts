import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Semver used by Panephone releases: MAJOR.MINOR.PATCH, optional pre-release and build. */
export const APP_VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function isAppVersion(value: unknown): value is string {
  return typeof value === "string" && APP_VERSION_PATTERN.test(value);
}

export function readAppVersion(packageJsonPath: string): string {
  const raw = JSON.parse(readFileSync(packageJsonPath, "utf8")) as { version?: unknown };
  if (!isAppVersion(raw.version)) {
    throw new Error(`Invalid app version in ${packageJsonPath}`);
  }
  return raw.version;
}

/** `server/src` and `server/dist` both sit two levels under the repo root. */
export function repoPackageJsonPath(fromUrl = import.meta.url): string {
  return join(dirname(fileURLToPath(fromUrl)), "..", "..", "package.json");
}

export const APP_VERSION = readAppVersion(repoPackageJsonPath());
