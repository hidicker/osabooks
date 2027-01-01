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
  syncHashForCloudBookSwitch,
  prepareHashForCloudBook,
  runInPopstate,
  isRestoringRoute,
  registerDirtyGuard,
  hasUnsavedEditorChanges,
  confirmLeaveDirty,
  entityFilterFor,
} = await import(pathToFileURL(routerBundle).href);

const BOOK_UUID = "11111111-2222-3333-4444-555555555555";
const BOOK_UUID_B = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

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

test("dirty guard reports unsaved editor state and discards on confirmed leave so it never re-prompts", () => {
  let dirty = false;
  let discards = 0;
  registerDirtyGuard(
    () => dirty,
    () => {
      discards += 1;
      dirty = false;
    },
  );
  assert.equal(hasUnsavedEditorChanges(), false);

  const origWindow = globalThis.window;
  let promptCount = 0;
  let answer = false;
  globalThis.window = {
    confirm: () => {
      promptCount += 1;
      return answer;
    },
  };
  try {
    dirty = true;
    assert.equal(hasUnsavedEditorChanges(), true);

    // Cancelling keeps the editor dirty and blocks leaving.
    answer = false;
    assert.equal(confirmLeaveDirty(), false);
    assert.equal(promptCount, 1);
    assert.equal(discards, 0);
    assert.equal(dirty, true);

    // Confirming calls discard() and clears dirty state so subsequent pages do not prompt again.
    answer = true;
    assert.equal(confirmLeaveDirty(), true);
    assert.equal(promptCount, 2);
    assert.equal(discards, 1);
    assert.equal(dirty, false);
    assert.equal(hasUnsavedEditorChanges(), false);

    assert.equal(confirmLeaveDirty(), true);
    assert.equal(promptCount, 2);
  } finally {
    globalThis.window = origWindow;
  }
});

test("syncHashForCloudBookSwitch clears stale book hashes on switch but preserves matching deep links and auth callbacks", () => {
  // Switching from Book A to Book B (or starting new set / moving books online) must clear Book A's hash.
  assert.equal(syncHashForCloudBookSwitch(`#/b/${BOOK_UUID}/books`, BOOK_UUID_B), "");
  assert.equal(syncHashForCloudBookSwitch("#/books", BOOK_UUID_B), "");
  // Signing out or deleting active book clears any #/... hash.
  assert.equal(syncHashForCloudBookSwitch(`#/b/${BOOK_UUID}/books`, null), "");
  assert.equal(syncHashForCloudBookSwitch("#/invoices/INV-1", null), "");
  // Deep link or popstate already targeting Book B is preserved.
  assert.equal(syncHashForCloudBookSwitch(`#/b/${BOOK_UUID_B}/invoices/INV-0042`, BOOK_UUID_B), null);
  // Renaming the currently open Book A preserves its hash.
  assert.equal(syncHashForCloudBookSwitch(`#/b/${BOOK_UUID}/books`, BOOK_UUID), null);
  // Non-route hashes (Supabase recovery/OAuth callbacks, in-page anchors) are never touched.
  assert.equal(syncHashForCloudBookSwitch("#access_token=abc&type=recovery", BOOK_UUID_B), null);
  assert.equal(syncHashForCloudBookSwitch("#import-feed", null), null);

  // prepareHashForCloudBook updates location via history.replaceState before reload.
  const origHistory = globalThis.history;
  const origLocation = globalThis.location;
  const fakeLoc = { pathname: "/", search: "", hash: `#/b/${BOOK_UUID}/books` };
  let replaced = null;
  globalThis.location = fakeLoc;
  globalThis.history = {
    replaceState: (_s, _t, url) => {
      replaced = url;
      fakeLoc.hash = "";
    },
  };
  try {
    prepareHashForCloudBook(BOOK_UUID_B);
    assert.equal(replaced, "/");
    assert.equal(fakeLoc.hash, "");
  } finally {
    globalThis.history = origHistory;
    globalThis.location = origLocation;
  }
});

test("report routes preserve custom period dates, comparison, and GST inclusive setting", () => {
  const hash = formatRoute({
    bookId: BOOK_UUID,
    page: "reports",
    record: "pl",
    params: {
      entity: "ent-1",
      year: "2026",
      basis: "cash",
      period: "custom",
      from: "2025-07-01",
      to: "2025-09-30",
      compare: "1",
      gst: "gross",
    },
  });
  assert.equal(
    hash,
    `#/b/${BOOK_UUID}/reports/pl?entity=ent-1&year=2026&basis=cash&period=custom&from=2025-07-01&to=2025-09-30&compare=1&gst=gross`,
  );
  assert.deepEqual(parseRoute(hash), {
    bookId: BOOK_UUID,
    page: "reports",
    record: "pl",
    params: {
      entity: "ent-1",
      year: "2026",
      basis: "cash",
      period: "custom",
      from: "2025-07-01",
      to: "2025-09-30",
      compare: "1",
      gst: "gross",
    },
  });
});

test("a link with no entity, or one not in these books, shows every entity", () => {
  const known = [{ id: "kea" }, { id: "matai" }];
  const asked = (hash) => entityFilterFor(parseRoute(hash).params.entity, known);
  // "" is every entity throughout the app; "all" once emptied the balance
  // sheet and GST return on any refresh or Back.
  assert.equal(asked("#/invoices"), "");
  assert.equal(asked("#/invoices?entity=all"), "");
  assert.equal(asked("#/invoices?entity=gone"), "");
  assert.equal(asked("#/invoices?entity=matai"), "matai");
});

test("nothing sets or compares the entity filter with a word for every entity", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const src = join(webRoot, "src");
  const bad = readdirSync(src, { recursive: true })
    .filter((f) => String(f).endsWith(".ts"))
    .filter((f) => /entityFilter\s*(=|===|!==)\s*"[^"]+"/.test(readFileSync(join(src, String(f)), "utf8")));
  assert.deepEqual(bad, []);
});

test("a link names the folder its books are kept in, and an older link names none (F53)", () => {
  const route = { folderId: "My.books-2", page: "invoices", record: "INV/1", params: {} };
  assert.equal(formatRoute(route), "#/f/My.books-2/invoices/INV%2F1");
  assert.deepEqual(parseRoute(formatRoute(route)), route);
  assert.deepEqual(parseRoute("#/invoices/INV-1"), { page: "invoices", record: "INV-1", params: {} });
  assert.equal(parseRoute("#/f/../invoices").folderId, undefined, "a name no folder may have is no folder");
  assert.equal(formatRoute({ folderId: "..", page: "invoices", params: {} }), "#/invoices");
});

test("what a link could not find is said until the app is at another address (F51)", async () => {
  const bundle = join(out, "notice.mjs");
  await build({
    stdin: { contents: `export * from "./route-notice.ts"; export * from "./router.ts";`, resolveDir: join(webRoot, "src"), loader: "ts" },
    bundle: true, platform: "node", format: "esm", target: ["node20"], outfile: bundle, logLevel: "silent",
  });
  const was = [globalThis.location, globalThis.history];
  globalThis.location = { hash: "", pathname: "/", search: "" };
  globalThis.history = { pushState() {}, replaceState() {} };
  try {
    const n = await import(pathToFileURL(bundle).href);
    n.syncRoute({ page: "invoices", params: {} }, "replace");
    n.sayLinkNotice(n.notInTheseBooks("Invoice INV-9999", "every invoice"));
    n.syncRoute({ page: "invoices", params: {} }, "replace");
    assert.equal(n.linkNotice(), "Invoice INV-9999 is not in these books. Showing every invoice instead.", "drawn again: still said");
    n.syncRoute({ page: "reports", params: {} });
    assert.equal(n.linkNotice(), "");
  } finally {
    [globalThis.location, globalThis.history] = was;
  }
});
