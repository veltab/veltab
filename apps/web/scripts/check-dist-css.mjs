// Guard against the console-CSS wiring regression: if the shared
// console package's Tailwind sources stop reaching this app's
// stylesheet, console-only utilities silently vanish from the
// bundle and every page renders with a broken layout while the
// build stays green. Fail the build instead.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const assetsDir = new URL("../dist/assets/", import.meta.url).pathname;
const css = readdirSync(assetsDir)
  .filter((f) => f.endsWith(".css"))
  .map((f) => readFileSync(join(assetsDir, f), "utf8"))
  .join("\n");
const sentinels = ["max-w-\\[1440px\\]", "text-\\[22px\\]"];
const missing = sentinels.filter((s) => !css.includes(s));
if (missing.length > 0) {
  console.error(
    `check-dist-css: built CSS is missing console utilities (${missing.join(", ")}). ` +
      "The @veltab/console Tailwind sources are not reaching apps/web/src/globals.css.",
  );
  process.exit(1);
}
console.log("check-dist-css: console utilities present");
