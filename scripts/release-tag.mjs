#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function releaseTag(version) {
  if (typeof version !== "string" || !SEMVER.test(version)) {
    throw new Error(`Invalid app version: ${version}`);
  }
  return `v${version}`;
}

export function shouldCreateRelease({ version, existingTags }) {
  const tag = releaseTag(version);
  return !existingTags.includes(tag);
}

const invokedDirectly = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const tag = releaseTag(pkg.version);
  process.stdout.write(`${tag}\n`);
}
