import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { releaseTag, shouldCreateRelease } from "../../scripts/release-tag.mjs";

describe("release tag", () => {
  it("creates v0.1.0 when that tag does not exist yet", () => {
    assert.equal(releaseTag("0.1.0"), "v0.1.0");
    assert.equal(shouldCreateRelease({ version: "0.1.0", existingTags: [] }), true);
  });

  it("skips a release when main already has the tag for this version", () => {
    assert.equal(shouldCreateRelease({ version: "0.1.0", existingTags: ["v0.1.0"] }), false);
  });

  it("rejects a version that is not semantic", () => {
    assert.throws(() => releaseTag("0.1"), /Invalid app version/);
  });
});
