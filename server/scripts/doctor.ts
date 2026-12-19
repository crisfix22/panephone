/**
 * Checks that this machine can run Panephone.
 *
 *   npm run doctor
 */
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { config } from "../src/config.js";
import { listAvds } from "../src/android/avd-catalog.js";

let failed = 0;

function ok(label: string, detail = "") {
  console.log(`ok    ${label}${detail ? `  ${detail}` : ""}`);
}

function fail(label: string, detail: string) {
  failed += 1;
  console.log(`fail  ${label}  ${detail}`);
}

const [major, minor] = process.versions.node.split(".").map(Number);
if (major > 22 || (major === 22 && minor >= 13)) ok("Node.js", process.versions.node);
else fail("Node.js", `need >= 22.13, found ${process.versions.node}`);

if (existsSync(config.sdkRoot)) ok("Android SDK", config.sdkRoot);
else fail("Android SDK", `not found at ${config.sdkRoot}. Set ANDROID_SDK_ROOT.`);

if (existsSync(config.adbPath)) {
  const adb = spawnSync(config.adbPath, ["version"], { encoding: "utf8" });
  if (adb.status === 0) ok("adb", adb.stdout.split("\n")[0] ?? config.adbPath);
  else fail("adb", adb.stderr || "adb version failed");
} else fail("adb", `not found at ${config.adbPath}`);

if (existsSync(config.emulatorPath)) ok("emulator", config.emulatorPath);
else fail("emulator", `not found at ${config.emulatorPath}`);

try {
  const avds = await listAvds();
  if (avds.length) ok("AVDs", avds.map((a) => a.id).join(", "));
  else fail("AVDs", `none in ${config.avdHome}. Create one in Android Studio.`);
} catch (err) {
  fail("AVDs", (err as Error).message);
}

if (failed) {
  console.log(`\n${failed} check(s) failed.`);
  process.exit(1);
}
console.log("\nReady to run Panephone.");
