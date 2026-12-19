import { config } from "../config.js";

let lookup: (versionId: string | null) => string | null = () => null;

/** Wire the version store so launch/reset can find the package of the uploaded APK. */
export function bindAppVersions(fn: (versionId: string | null) => string | null) {
  lookup = fn;
}

/**
 * Package to open or reset.
 * `APP_PACKAGE` wins when set. Otherwise the session version, then the current uploaded version.
 */
export function resolveAppPackage(versionId: string | null = null): string {
  if (config.appPackage) return config.appPackage;
  return lookup(versionId) || lookup(null) || "";
}
