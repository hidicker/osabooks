import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const out = mkdtempSync(join(tmpdir(), "nzosa-schedulec-"));
test.after(() => rmSync(out, { recursive: true, force: true }));
globalThis.window ??= Object.assign(globalThis, { addEventListener() {}, dispatchEvent() {} });
globalThis.document ??= { querySelectorAll: () => [], querySelector: () => null, getElementById: () => null, addEventListener() {} };
globalThis.location ??= { protocol: "http:", hostname: "localhost", hash: "", search: "", pathname: "/" };
await build({
  stdin: { contents: `export { offersScheduleC } from "./daily/country-reports.ts";`, resolveDir: src, loader: "ts" },
  bundle: true, platform: "node", format: "esm", target: ["node20"],
  define: { __NZOSA_EDITION__: '"nz"' }, outfile: join(out, "m.mjs"), logLevel: "silent",
});
const { offersScheduleC } = await import(pathToFileURL(join(out, "m.mjs")).href);

test("Schedule C is offered unless every business is a corporation", () => {
  const corporation = { kind: "business", structure: "company" };
  assert.equal(offersScheduleC([corporation]), false);
  assert.equal(offersScheduleC([corporation, { kind: "residential" }]), false);
  assert.equal(offersScheduleC([corporation, { kind: "business", structure: "sole-trader" }]), true);
  assert.equal(offersScheduleC([{ kind: "business" }]), true, "a business whose structure is not said");
  assert.equal(offersScheduleC([]), true);
});
