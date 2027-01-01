import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const out = mkdtempSync(join(tmpdir(), "nzosa-profiles-"));
test.after(() => rmSync(out, { recursive: true, force: true }));
globalThis.window ??= Object.assign(globalThis, { addEventListener() {}, dispatchEvent() {} });
globalThis.document ??= { querySelectorAll: () => [], querySelector: () => null, getElementById: () => null, addEventListener() {} };
globalThis.location ??= { protocol: "http:", hostname: "localhost", hash: "", search: "", pathname: "/" };
await build({
  stdin: { contents: `export * from "./modules.ts"; export { state } from "./state.ts";`, resolveDir: src, loader: "ts" },
  bundle: true, platform: "node", format: "esm", target: ["node20"],
  define: { __NZOSA_EDITION__: '"nz"' }, outfile: join(out, "m.mjs"), logLevel: "silent",
});
const { state, applyPreset, moduleOn, presetMatches, presetTurnsOff, presetWhat, presetsHere } = await import(pathToFileURL(join(out, "m.mjs")).href);

test("a profile leaves Statement reconciliation on in American and Australian books (F55)", async () => {
  for (const country of ["us", "au"]) {
    for (const { id } of (state.ledger = { ...state.ledger, jurisdiction: country, modules: {} }, presetsHere())) {
      state.ledger = { ...state.ledger, modules: { xero: true } };
      const preset = presetsHere().find((p) => p.id === id);
      assert.equal(presetTurnsOff(preset).some((m) => m.id === "statements"), false);
      await applyPreset(id);
      assert.equal(moduleOn("statements"), true, `${country} ${id}`);
      assert.equal(state.ledger.modules.xero, true);
      assert.equal(presetMatches(preset), true);
    }
  }
});

test("a profile still turns off what the profiles choose between, and keeps a choice they do not", async () => {
  state.ledger = { ...state.ledger, jurisdiction: "nz", modules: { payroll: true, register: true, statements: false } };
  await applyPreset("sole-trader");
  assert.equal(moduleOn("payroll"), false);
  assert.equal(moduleOn("business"), true);
  assert.equal(moduleOn("register"), true);
  assert.equal(moduleOn("statements"), false);
});

test("American profiles do not speak of GST", () => {
  state.ledger = { ...state.ledger, jurisdiction: "us", modules: {} };
  for (const preset of presetsHere()) assert.doesNotMatch(presetWhat(preset), /GST/, preset.id);
  state.ledger = { ...state.ledger, jurisdiction: "nz" };
  assert.match(presetWhat(presetsHere().find((p) => p.id === "company")), /GST and company tax/);
});
