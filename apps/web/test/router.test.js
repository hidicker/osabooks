import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = join(here, "..");
const out = mkdtempSync(join(tmpdir(), "nzosa-router-"));
const routerBundle = join(out, "router.mjs");
await build({
  entryPoints: [join(webRoot, "src", "router.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: ["node20"],
  outfile: routerBundle,
  logLevel: "silent",
});
test.after(() => rmSync(out, { recursive: true, force: true }));

const {
  parseRoute,
  formatRoute,
  syncRoute,
  runInPopstate,
  isRestoringRoute,
  registerDirtyGuard,
  hasUnsavedEditorChanges,
} = await import(pathToFileURL(routerBundle).href);

const BOOK_UUID = "11111111-2222-3333-4444-555555555555";

test("parseRoute parses page, report, record, cloud bookId, and safe query params", () => {
  assert.deepEqual(parseRoute("#/reconcile"), { page: "reconcile", params: {} });
  assert.deepEqual(parseRoute("#/reports/pl?entity=ent-1&year=2026&basis=cash"), {
    page: "reports",
    record: "pl",
    params: { entity: "ent-1", year: "2026", basis: "cash" },
  });
  assert.deepEqual(parseRoute(`#/b/${BOOK_UUID}/invoices/INV-0042`), {
    bookId: BOOK_UUID,
    page: "invoices",
    record: "INV-0042",
    params: {},
  });
  assert.deepEqual(parseRoute("#/invoices/INV%2F2026%2F01"), {
    page: "invoices",
    record: "INV/2026/01",
    params: {},
  });
});

test("parseRoute ignores non-route hashes (Supabase auth callbacks and in-page anchors)", () => {
  assert.equal(parseRoute(""), null);
  assert.equal(parseRoute("#"), null);
  assert.equal(parseRoute("#access_token=abc&refresh_token=xyz&type=recovery"), null);
  assert.equal(parseRoute("#error=access_denied&error_description=expired"), null);
  assert.equal(parseRoute("#import-feed"), null);
  assert.equal(parseRoute("#rules-body"), null);
  assert.equal(parseRoute("#/Bad Page!"), null);
});

test("parseRoute strips invalid query values and default entity=all", () => {
  assert.deepEqual(parseRoute("#/reports/pl?entity=all&year=abc&basis=weird"), {
    page: "reports",
    record: "pl",
    params: {},
  });
});

test("formatRoute round-trips canonical routes and encodes special characters", () => {
  const hash = formatRoute({
    bookId: BOOK_UUID,
    page: "reports",
    record: "pl",
    params: { entity: "ent-1", year: "2026", basis: "posted" },
  });
  assert.equal(hash, `#/b/${BOOK_UUID}/reports/pl?entity=ent-1&year=2026&basis=posted`);
  assert.deepEqual(parseRoute(hash), {
    bookId: BOOK_UUID,
    page: "reports",
    record: "pl",
    params: { entity: "ent-1", year: "2026", basis: "posted" },
  });

  const slashHash = formatRoute({ page: "invoices", record: "INV/2026/01", params: {} });
  assert.equal(slashHash, "#/invoices/INV%2F2026%2F01");
  assert.deepEqual(parseRoute(slashHash), { page: "invoices", record: "INV/2026/01", params: {} });
});

test("syncRoute pushes, replaces, deduplicates, and skips during popstate restoration", () => {
  const origHistory = globalThis.history;
  const origLocation = globalThis.location;
  const calls = [];
  const fakeLoc = { pathname: "/", search: "?demo=trading", hash: "" };
  globalThis.location = fakeLoc;
  globalThis.history = {
    pushState: (_s, _t, url) => {
      calls.push({ kind: "push", url });
      fakeLoc.hash = url.slice(url.indexOf("#"));
    },
    replaceState: (_s, _t, url) => {
      calls.push({ kind: "replace", url });
      fakeLoc.hash = url.slice(url.indexOf("#"));
    },
  };
  try {
    syncRoute({ page: "reconcile", params: {} }, "replace");
    assert.deepEqual(calls, [{ kind: "replace", url: "/?demo=trading#/reconcile" }]);

    // Same route does not push duplicate history.
    syncRoute({ page: "reconcile", params: {} }, "push");
    assert.equal(calls.length, 1);

    // Moving to a new page pushes.
    syncRoute({ page: "invoices", record: "INV-01", params: {} }, "push");
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], { kind: "push", url: "/?demo=trading#/invoices/INV-01" });

    // Inside runInPopstate, syncRoute does not call pushState/replaceState.
    runInPopstate(() => {
      assert.equal(isRestoringRoute(), true);
      syncRoute({ page: "reports", record: "pl", params: {} }, "push");
    });
    assert.equal(isRestoringRoute(), false);
    assert.equal(calls.length, 2);
  } finally {
    globalThis.history = origHistory;
    globalThis.location = origLocation;
  }
});

test("dirty guard reports unsaved editor state", () => {
  let dirty = false;
  registerDirtyGuard(() => dirty);
  assert.equal(hasUnsavedEditorChanges(), false);
  dirty = true;
  assert.equal(hasUnsavedEditorChanges(), true);
  dirty = false;
  assert.equal(hasUnsavedEditorChanges(), false);
});
