import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

/**
 * Two tabs, two sets of books, one OsaBooks on this computer.
 *
 * The server has one set open at a time. A tab left open on books A while
 * another opened books B used to save A's parts into B: wherever the two sets'
 * part versions matched, with a success answer. These run the page's own code,
 * loaded once for each tab, against the real server on invented books.
 */
const keys = mkdtempSync(join(tmpdir(), "nzosa-keys-"));
process.env.OSABOOKS_SECRETS = keys;
const out = mkdtempSync(join(tmpdir(), "nzosa-two-books-"));
const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const bundle = join(out, "page.mjs");
await build({
  stdin: {
    contents: `
      export * from "./store.js";
      export { deleteFile, getFile, putFile } from "./files.js";
      export { feedStatus } from "./feed-route.js";
      export { aiSetKey, aiStatus } from "./ai-backend.js";
    `,
    resolveDir: src,
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  target: ["node20"],
  define: { __NZOSA_EDITION__: '"nz"' },
  outfile: bundle,
  logLevel: "silent",
});
const { startServer } = await import("../server.js");

const realFetch = globalThis.fetch;
globalThis.location = { protocol: "http:", hostname: "127.0.0.1" };
test.after(() => {
  globalThis.fetch = realFetch;
  for (const folder of [out, keys]) rmSync(folder, { recursive: true, force: true });
});

const A_ONE = { code: "200", name: "Kea sales", type: "Revenue" };
const A_TWO = { code: "400", name: "Kea rent", type: "Expense" };
const B_ONE = { code: "200", name: "Tui sales", type: "Revenue" };
const JSON_TYPE = { "content-type": "application/json" };

let tabs = 0;
/** A server on a folder of its own, and tabs on it. */
async function onServer(work) {
  const root = mkdtempSync(join(tmpdir(), "nzosa-two-books-ledgers-"));
  const running = await startServer({ port: 0, ledgerRoot: root, ledgerId: "book-a" });
  const base = `http://127.0.0.1:${running.port}`;
  globalThis.fetch = (url, init) => realFetch(new URL(String(url), `${base}/`), init);
  const openTab = async () => {
    const page = await import(`${pathToFileURL(bundle).href}?tab=${(tabs += 1)}`);
    const troubles = [];
    page.onSaveTrouble((trouble) => troubles.push(trouble));
    return { page, troubles, ledger: (await page.load()).ledger };
  };
  const chart = (book) => {
    const file = join(root, book, "chart.json");
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).data.map((account) => account.name) : null;
  };
  try {
    await work({ root, base, openTab, chart });
  } finally {
    running.stop();
    running.server.closeAllConnections();
    rmSync(root, { recursive: true, force: true });
  }
}

/** Tab 1 on book A and tab 2 on book B, both charts at the same version. */
async function twoTabs(server) {
  const one = await server.openTab();
  assert.equal(await one.page.savePart({ ...one.ledger, chart: [A_ONE] }, "chart"), true);
  const two = await server.openTab();
  two.ledger = await two.page.switchLedger("book-b");
  assert.equal(await two.page.savePart({ ...two.ledger, chart: [B_ONE] }, "chart"), true);
  return { one, two };
}

/** Every file under a folder and what it holds. */
function contents(folder) {
  const held = {};
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath ?? entry.path, entry.name);
    held[file.slice(folder.length)] = readFileSync(file, "utf8");
  }
  return held;
}

test("a tab left on other books cannot save over the ones now open, at once or on a second try", async () => {
  await onServer(async (server) => {
    const { one, two } = await twoTabs(server);
    const first = await one.page.savePart({ ...one.ledger, chart: [A_ONE, A_TWO] }, "chart");
    assert.deepEqual(server.chart("book-b"), ["Tui sales"], "book B is as tab 2 saved it");
    assert.equal(first, false);
    assert.equal(one.troubles.at(-1)?.kind, "other-books");
    assert.match(one.troubles.at(-1).why, /another tab/);
    assert.equal(one.page.hasUnsavedChanges(), true);

    // Nothing in the refusal may let the next try through.
    for (let again = 0; again < 2; again += 1) {
      assert.equal(await one.page.savePart({ ...one.ledger, chart: [A_TWO, A_ONE] }, "chart"), false);
    }
    assert.deepEqual(server.chart("book-b"), ["Tui sales"]);
    assert.deepEqual(server.chart("book-a"), ["Kea sales"]);

    // The tab whose books are open is not held up.
    assert.equal(await two.page.savePart({ ...two.ledger, chart: [B_ONE, A_TWO] }, "chart"), true);
    assert.deepEqual(server.chart("book-b"), ["Tui sales", "Kea rent"]);
    assert.deepEqual(two.troubles, []);
  });
});

test("a copy starts at the same versions as the books it came from, and is still not written over", async () => {
  await onServer(async (server) => {
    const one = await server.openTab();
    assert.equal(await one.page.save({ ...one.ledger, chart: [A_ONE] }), true);
    const two = await server.openTab();
    assert.deepEqual(await two.page.copyLedger("book-a", "book-copy", "Copy"), { ok: true, why: "" });
    await two.page.switchLedger("book-copy");
    const before = contents(join(server.root, "book-copy"));
    // Several parts in one change, as the whole books are saved.
    assert.equal(await one.page.save({ ...one.ledger, chart: [A_ONE, A_TWO], assets: [] }), false);
    assert.deepEqual(contents(join(server.root, "book-copy")), before);
  });
});

test("attachments stay with the books they belong to", async () => {
  await onServer(async (server) => {
    const { one, two } = await twoTabs(server);
    const id = "att-0000same";
    assert.equal(await two.page.putFile(id, new Blob(["tui receipt"])), true);
    // Larger than one network read, so a refusal before the body is read is seen to arrive.
    assert.equal(await one.page.putFile(id, new Blob(["kea".repeat(1_500_000)])), false, "not written over");
    assert.equal(await one.page.getFile(id, "text/plain"), null, "not shown as book A's");
    await one.page.deleteFile(id);
    assert.equal(await (await two.page.getFile(id, "text/plain")).text(), "tui receipt", "nor removed");
    assert.equal(existsSync(join(server.root, "book-a", "attachments")), false);
    await two.page.deleteFile(id);
    assert.equal(await two.page.getFile(id, "text/plain"), null);
  });
});

test("clearing, restoring, the morning's notes, feeds and AI from a tab on other books change nothing", async () => {
  await onServer(async (server) => {
    const { one } = await twoTabs(server);
    const before = contents(server.root);
    assert.equal(await one.page.clearStore(), false);
    const restored = await one.page.replaceBooks({
      ledger: { ...one.ledger, chart: [A_TWO] },
      rules: null,
      rulesArchive: { version: 1, entries: [] },
      events: [],
    });
    assert.equal(restored.ok, false);
    assert.equal(await one.page.writeNightlyPart({ log: [] }), false);
    assert.equal(await one.page.readNightlyPart(), null);
    assert.equal(await one.page.loadRules(), null);
    assert.equal(await one.page.feedStatus(), null);
    assert.equal(await one.page.aiStatus(), null);
    assert.equal((await one.page.aiSetKey("")).ok, false);
    assert.deepEqual(contents(server.root), before);
  });
});

test("every request about a set of books is refused for other books, before anything is read or written", async () => {
  await onServer(async (server) => {
    await twoTabs(server);
    const before = contents(server.root);
    const kept = contents(keys);
    for (const [method, paths] of Object.entries({
      GET: [
        "ledger", "suggested", "nightly", "attachments/att-0000same", "ledger/archives", "feed", "feed/accounts",
        "feed/transactions", "wise", "wise/balances", "wise/statement", "simplefin", "simplefin/accounts",
        "simplefin/transactions", "ai",
      ],
      PUT: [
        "ledger/parts", "ledger/parts/chart", "ledger/restoring/00000000-0000/chart", "nightly", "attachments/att-0000same",
        "feed", "feed/accounts", "feed/settings", "wise", "wise/accounts", "simplefin", "simplefin/accounts", "ai",
      ],
      POST: [
        "ledger/restoring/00000000-0000", "ledger/archive", "ledger/restore", "ledger/copy", "stripe", "ai/suggest",
        "ai/ask", "ai/document", "ai/converse",
      ],
      DELETE: ["ledger/restoring/00000000-0000", "attachments/att-0000same", "feed", "wise", "simplefin", "ai"],
    })) {
      for (const path of paths) {
        const response = await fetch(`api/${path}`, {
          method,
          headers: { ...JSON_TYPE, "x-osabooks-book": "book-a" },
          ...(method === "PUT" || method === "POST" ? { body: "{}" } : {}),
        });
        assert.equal(response.status, 412, `${method} ${path}`);
        const body = await response.json();
        assert.deepEqual(Object.keys(body), ["error"], `${method} ${path} hands back no version to adopt`);
      }
    }
    assert.deepEqual(contents(server.root), before);
    assert.deepEqual(contents(keys), kept);
  });
});

test("books switched while a save is still arriving: the save is refused, not put in either", async () => {
  await onServer(async (server) => {
    const two = await server.openTab();
    for (const [path, body] of [
      ["ledger/parts/chart", JSON.stringify({ version: 0, data: [A_ONE] })],
      ["attachments/att-0000slow", "kea receipt"],
    ]) {
      await two.page.switchLedger("book-a");
      const answered = new Promise((resolve, reject) => {
        const slow = httpRequest(`${server.base}/api/${path}`, {
          method: "PUT",
          headers: { ...JSON_TYPE, "x-osabooks-book": "book-a", "content-length": Buffer.byteLength(body) },
        });
        slow.on("response", (response) => {
          response.resume();
          resolve(response.statusCode);
        });
        slow.on("error", reject);
        slow.write(body.slice(0, 5));
        setTimeout(() => {
          void two.page.switchLedger("book-b").then(() => slow.end(body.slice(5)));
        }, 100);
      });
      assert.equal(await answered, 412, path);
    }
    for (const book of ["book-a", "book-b"]) {
      assert.equal(server.chart(book), null);
      assert.equal(existsSync(join(server.root, book, "attachments", "att-0000slow")), false);
    }
  });
});

test("a page from before this, naming no books, may read but not write; a script still may", async () => {
  await onServer(async (server) => {
    const write = (headers) =>
      fetch("api/ledger/parts/chart", {
        method: "PUT",
        headers: { ...JSON_TYPE, ...headers },
        body: JSON.stringify({ version: 0, data: [A_ONE] }),
      });
    // What a browser adds to a page's own request, and a script does not.
    for (const headers of [{ origin: server.base }, { "sec-fetch-site": "same-origin" }]) {
      const refused = await write(headers);
      assert.equal(refused.status, 428);
      assert.match((await refused.json()).error, /[Rr]eload/);
      assert.equal(server.chart("book-a"), null);
      assert.equal((await fetch("api/ledger", { headers })).status, 200);
    }
    assert.equal((await write({})).status, 200);
    assert.deepEqual(server.chart("book-a"), ["Kea sales"]);
  });
});

test("one tab saves, switches books and back, and saves again as before", async () => {
  await onServer(async (server) => {
    const tab = await server.openTab();
    assert.equal(await tab.page.savePart({ ...tab.ledger, chart: [A_ONE] }, "chart"), true);
    const b = await tab.page.switchLedger("book-b", "Tui");
    assert.equal(tab.page.ledgerId(), "book-b");
    assert.equal(await tab.page.savePart({ ...b, chart: [B_ONE] }, "chart"), true);
    assert.equal(await tab.page.putFile("att-0000mine", new Blob(["tui"])), true);
    const a = await tab.page.switchLedger("book-a");
    assert.deepEqual(a.chart, [A_ONE]);
    assert.equal(await tab.page.savePart({ ...a, chart: [A_ONE, A_TWO] }, "chart"), true);
    assert.deepEqual(server.chart("book-a"), ["Kea sales", "Kea rent"]);
    assert.deepEqual(server.chart("book-b"), ["Tui sales"]);
    assert.equal(await tab.page.clearStore(), true);
    assert.deepEqual(tab.troubles, []);

    // Reloaded: a tab opened afresh is on the books the server has.
    const again = await server.openTab();
    assert.equal(again.page.ledgerId(), "book-a");
    assert.equal(await again.page.savePart({ ...again.ledger, chart: [A_TWO] }, "chart"), true);
  });
});

test("books whose folder was named by hand, with letters a header cannot carry, still save", async () => {
  const root = mkdtempSync(join(tmpdir(), "nzosa-two-books-named-"));
  mkdirSync(join(root, "Café Kōwhai"));
  writeFileSync(join(root, "Café Kōwhai", "ledger.json"), JSON.stringify({ name: "Café Kōwhai" }));
  const running = await startServer({ port: 0, ledgerRoot: root, ledgerId: "Café Kōwhai" });
  globalThis.fetch = (url, init) => realFetch(new URL(String(url), `http://127.0.0.1:${running.port}/`), init);
  try {
    const page = await import(`${pathToFileURL(bundle).href}?tab=${(tabs += 1)}`);
    const { ledger } = await page.load();
    assert.equal(await page.savePart({ ...ledger, chart: [A_ONE] }, "chart"), true);
  } finally {
    running.stop();
    running.server.closeAllConnections();
    rmSync(root, { recursive: true, force: true });
  }
});
