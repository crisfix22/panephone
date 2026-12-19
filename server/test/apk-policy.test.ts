import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { apkPolicyError } from "../src/versions/apk-policy.ts";

describe("apkPolicyError", () => {
  it("accepts any package when APP_PACKAGE is empty", () => {
    assert.equal(
      apkPolicyError(
        { packageName: "com.example.app", debuggable: false },
        { expectedPackage: "", allowDebug: true },
      ),
      null,
    );
  });

  it("rejects a package that does not match APP_PACKAGE", () => {
    const error = apkPolicyError(
      { packageName: "com.other.app", debuggable: false },
      { expectedPackage: "com.example.app", allowDebug: true },
    );
    assert.match(error ?? "", /com\.other\.app/);
  });

  it("rejects debug builds when they are not allowed", () => {
    const error = apkPolicyError(
      { packageName: "com.example.app", debuggable: true },
      { expectedPackage: "", allowDebug: false },
    );
    assert.match(error ?? "", /Debug/);
  });
});
