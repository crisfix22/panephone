import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defaultSdkRoot, resolveSdkRoot, sdkBinary } from "../src/android/sdk-path.ts";

describe("SDK paths", () => {
  it("uses the macOS Android Studio location", () => {
    assert.equal(defaultSdkRoot("darwin", "/Users/ada"), "/Users/ada/Library/Android/sdk");
  });

  it("uses the Linux Android Studio location", () => {
    assert.equal(defaultSdkRoot("linux", "/home/ada"), "/home/ada/Android/Sdk");
  });

  it("prefers ANDROID_SDK_ROOT over the platform default", () => {
    assert.equal(
      resolveSdkRoot({ ANDROID_SDK_ROOT: "/opt/android" }, "linux", "/home/ada"),
      "/opt/android",
    );
  });

  it("adds .exe on Windows", () => {
    assert.equal(sdkBinary("adb", "win32"), "adb.exe");
    assert.equal(sdkBinary("adb", "linux"), "adb");
  });
});
