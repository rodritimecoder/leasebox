import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/build-ui.mjs", import.meta.url));
const uiPath = fileURLToPath(new URL("../src/ui.ts", import.meta.url));
const before = readFileSync(uiPath, "utf8");

const result = spawnSync(process.execPath, [script, "--check"], { encoding: "utf8" });
assert.equal(result.status, 0, result.stderr || result.stdout);
assert.match(result.stdout, /OK src\/ui\.ts matches web\/ sources/);
assert.equal(readFileSync(uiPath, "utf8"), before, "--check must not rewrite src/ui.ts");
console.log("PASS: src/ui.ts matches web/ sources (run `npm run build:ui` after editing web/)");
