import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { APP_VERSION, isAppVersion, readAppVersion, repoPackageJsonPath } from "../src/app-version.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("app version", () => {
  it("reads the current Panephone version from the repo package.json", () => {
    assert.equal(APP_VERSION, "0.1.0");
    assert.equal(readAppVersion(repoPackageJsonPath()), "0.1.0");
  });

  it("keeps the root, server, and web package versions in sync", () => {
    const versions = ["package.json", "server/package.json", "web/package.json"].map((file) => {
      const pkg = JSON.parse(readFileSync(join(repoRoot, file), "utf8")) as { version: string };
      return pkg.version;
    });
    assert.deepEqual(versions, ["0.1.0", "0.1.0", "0.1.0"]);
  });

  it("accepts a semantic version", () => {
    assert.equal(isAppVersion("0.1.0"), true);
    assert.equal(isAppVersion("1.2.3-beta.1"), true);
  });

  it("rejects a missing or invalid version", () => {
    const dir = mkdtempSync(join(tmpdir(), "panephone-version-"));
    const file = join(dir, "package.json");
    writeFileSync(file, JSON.stringify({ name: "panephone" }));
    assert.throws(() => readAppVersion(file), /Invalid app version/);

    writeFileSync(file, JSON.stringify({ version: "v0.1" }));
    assert.throws(() => readAppVersion(file), /Invalid app version/);
    assert.equal(isAppVersion("0.1"), false);
  });
});
