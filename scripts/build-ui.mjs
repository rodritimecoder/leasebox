import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(resolve(root, "web/index.html"), "utf8");
const css = readFileSync(resolve(root, "web/styles.css"), "utf8");
const js = readFileSync(resolve(root, "web/app.js"), "utf8");

const bundled = html
  .replace("/*__INLINE_CSS__*/", () => css)
  .replace("/*__INLINE_JS__*/", () => js);

const escaped = JSON.stringify(bundled);
const output = `export const PRESENCE_PAGE: string = ${escaped};\n`;
const outPath = resolve(root, "src/ui.ts");

if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(outPath, "utf8");
  } catch {}
  if (current !== output) {
    console.error("src/ui.ts is out of date with web/ sources; run `npm run build:ui`");
    process.exit(1);
  }
  console.log("OK src/ui.ts matches web/ sources");
} else {
  writeFileSync(outPath, output, "utf8");
  console.log(`Built src/ui.ts (${bundled.length} bytes HTML bundle)`);
}
