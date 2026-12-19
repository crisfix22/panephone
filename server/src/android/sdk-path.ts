import { homedir } from "node:os";
import { join } from "node:path";

/** Default Android SDK location for this OS, used when ANDROID_SDK_ROOT and ANDROID_HOME are unset. */
export function defaultSdkRoot(platform = process.platform, home = homedir()): string {
  if (platform === "darwin") return join(home, "Library", "Android", "sdk");
  if (platform === "win32") return join(home, "AppData", "Local", "Android", "Sdk");
  return join(home, "Android", "Sdk");
}

export function resolveSdkRoot(
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
  home = homedir(),
): string {
  return env.ANDROID_SDK_ROOT || env.ANDROID_HOME || defaultSdkRoot(platform, home);
}

export function sdkBinary(name: "adb" | "emulator", platform = process.platform): string {
  return platform === "win32" ? `${name}.exe` : name;
}
