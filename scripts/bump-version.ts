import { readFileSync, writeFileSync } from "node:fs";

const releaseType = process.argv[2];
const partIndex = ["major", "minor", "patch"].indexOf(releaseType);
if (partIndex === -1) {
  throw new Error("Usage: node scripts/bump-version.ts <patch|minor|major>");
}

const manifest = JSON.parse(readFileSync("public/manifest.json", "utf8"));
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));

const currentVersion: unknown = manifest.version;
if (typeof currentVersion !== "string" || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(currentVersion)) {
  throw new Error("The manifest version must use major.minor.patch format.");
}

const parts = currentVersion.split(".").map(Number);
if (parts.some(part => part > 65535)) {
  throw new Error("Chrome version components cannot exceed 65535.");
}

parts[partIndex] += 1;
parts.fill(0, partIndex + 1);
if (parts[partIndex] > 65535) {
  throw new Error("The incremented Chrome version component exceeds 65535.");
}

const version = parts.join(".");
manifest.version = version;
pkg.version = version;
lock.version = version;
lock.packages[""].version = version;

for (const [filename, content] of [
  ["public/manifest.json", manifest],
  ["package.json", pkg],
  ["package-lock.json", lock]
] as const) {
  writeFileSync(filename, `${JSON.stringify(content, null, 2)}\n`);
}

console.log(version);
