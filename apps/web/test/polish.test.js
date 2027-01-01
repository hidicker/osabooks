import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const out = mkdtempSync(join(tmpdir(), "nzosa-polish-"));
test.after(() => rmSync(out, { recursive: true, force: true }));
globalThis.window ??= Object.assign(globalThis, { addEventListener() {}, dispatchEvent() {} });
globalThis.document ??= { querySelectorAll: () => [], querySelector: () => null, getElementById: () => null, addEventListener() {} };
globalThis.location ??= { protocol: "http:", hostname: "localhost", hash: "", search: "", pathname: "/" };
const kept = new Map();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, String(v)), removeItem: (k) => void kept.delete(k) },
});
await build({
  stdin: {
    contents: `export { detailFor } from "./variance.ts"; export { reverse } from "./events.ts"; export { currentDemoPersona, rememberDemoPersona } from "./demo-personas.ts";`,
    resolveDir: src, loader: "ts",
  },
  bundle: true, platform: "node", format: "esm", target: ["node20"],
  define: { __NZOSA_EDITION__: '"nz"' }, outfile: join(out, "m.mjs"), logLevel: "silent",
});
const { detailFor, reverse, currentDemoPersona, rememberDemoPersona } = await import(pathToFileURL(join(out, "m.mjs")).href);

test("the GST comparison puts no GST on a zero-rated sale", () => {
  const line = (id, amount, treatment) => ({
    amount, classification: { side: "sales", treatment },
    transaction: { id, date: "2026-05-01", otherParty: id, particulars: "", reference: "" },
  });
  const detail = detailFor({
    periodEnd: "2026-05-31", filedReturn: { lines: [] },
    computed: { lines: [line("Export", 230_000, "zero-rated"), line("Cafe", 11_500, "standard")] },
  });
  assert.deepEqual(detail.onlyOurs.map((l) => [l.who, l.gst]), [["Cafe", 1_500]]);
  assert.equal(detail.ourGst, 1_500);
});

test("choosing the main demo books is remembered, whatever the computer's time zone", () => {
  rememberDemoPersona("us");
  assert.equal(currentDemoPersona(), "us");
  rememberDemoPersona("");
  assert.equal(currentDemoPersona(), "");
  assert.equal([...kept.values()].at(-1), "", "kept as a choice, not forgotten");
});

test("undoing a rental heading takes it off and leaves the sub-type", () => {
  const was = { code: "2", name: "Mortgage", type: "Expense", taxCode: "", description: "", detailType: "standard" };
  const now = { ...was, rentalHeading: "interest" };
  const event = { id: "1", at: "1", who: "x", kind: "chartSubTypes", summary: "", before: [was], after: [now] };
  const ledger = reverse({ chart: [now, { ...now, code: "3" }] }, event);
  assert.deepEqual(ledger.chart, [was, { ...now, code: "3" }]);
});
