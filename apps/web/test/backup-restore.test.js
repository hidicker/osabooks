import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { commitRestore, listArchives, readLedger, readPart, stagePart, tidy, writeMeta, writePart } from "../ledger-folder.js";

/**
 * F87: a backup goes back whole or not at all. Written part by part over the
 * books, one that failed half way left some of each.
 */
const TOKEN = "11111111-2222-3333-4444-555555555555";

function books(t) {
  const folder = mkdtempSync(join(tmpdir(), "osabooks-restore-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeMeta(folder, { name: "Mine", created: "2026-01-01" });
  const entry = { id: "1", date: "2025-05-10", lines: [{ accountCode: "429", amount: 1 }, { accountCode: "090", amount: -1 }] };
  for (const [part, data] of [
    ["transactions", [{ id: "old", date: "2025-05-10", amount: -1 }]],
    ["decisions", { lockDates: { year: "2025-05-31" } }],
    ["invoices", [{ number: "INV-1" }]],
    ["posted", { version: 1, nextSeq: 2, entries: { 1: entry }, reversals: {} }],
  ]) assert.equal(writePart(folder, part, data, 0).ok, true);
  return folder;
}
const stage = (folder) => {
  stagePart(folder, TOKEN, "transactions", [{ id: "new", date: "2024-05-10", amount: -1 }]);
  stagePart(folder, TOKEN, "decisions", { overrides: {} });
};
const isOld = (folder) => {
  assert.equal(readPart(folder, "transactions").data[0].id, "old");
  assert.equal(readPart(folder, "invoices").data.length, 1);
};
const isNew = (folder) => {
  assert.equal(readPart(folder, "transactions").data[0].id, "new");
  assert.deepEqual(readPart(folder, "invoices").data, [], "what the backup does not hold is not left from the books before");
  assert.deepEqual(readPart(folder, "posted").data.entries, {});
  assert.equal(readdirSync(folder).some((n) => n.startsWith(".rest")), false, "nothing left behind");
  assert.equal(JSON.parse(readFileSync(join(folder, "ledger.json"), "utf8")).name, "Mine");
};

test("a backup replaces every part, and the books before are kept as a dated copy", (t) => {
  const folder = books(t);
  stage(folder);
  isOld(folder);
  const done = commitRestore(folder, TOKEN, ["transactions", "decisions"]);
  assert.equal(done.ok, true);
  isNew(folder);
  assert.equal(listArchives(folder).length, 1);
  assert.equal(readPart(join(folder, done.saved), "transactions").data[0].id, "old");
  const stale = writePart(folder, "transactions", [{ id: "old" }, { id: "stale" }], 1);
  assert.ok(stale.conflict, "a page still holding the books before cannot save over these");
});

test("a part that did not arrive: nothing is done", (t) => {
  const folder = books(t);
  stage(folder);
  assert.equal(commitRestore(folder, TOKEN, ["transactions", "decisions", "rules"]).ok, false);
  isOld(folder);
});

test("stopped before the backup all arrived: the books open as they were", (t) => {
  const folder = books(t);
  stage(folder);
  tidy(folder);
  readLedger(folder);
  isOld(folder);
  assert.equal(readdirSync(folder).some((n) => n.startsWith(".rest")), false);
});

test("stopped while being put in place, at either step: finished by the next opening", (t) => {
  // Part of the books before already moved to their dated copy.
  const first = books(t);
  stage(first);
  const ready = join(first, ".restore-ready");
  renameSync(join(first, `.restoring-${TOKEN}`), ready);
  writeFileSync(join(ready, "copy-name"), "2026-01-01-00-00-00");
  mkdirSync(join(first, "archive", "2026-01-01-00-00-00"), { recursive: true });
  renameSync(join(first, "invoices.json"), join(first, "archive", "2026-01-01-00-00-00", "invoices.json"));
  readLedger(first);
  isNew(first);
  assert.ok(existsSync(join(first, "archive", "2026-01-01-00-00-00", "transactions.json")));

  // Part of the backup already in its place.
  const second = books(t);
  stage(second);
  const placing = join(second, ".restore-placing");
  renameSync(join(second, `.restoring-${TOKEN}`), placing);
  writeFileSync(join(placing, "copy-name"), "2026-01-01-00-00-00");
  const kept = join(second, "archive", "2026-01-01-00-00-00");
  mkdirSync(kept, { recursive: true });
  for (const p of ["transactions", "decisions", "invoices", "posted"]) renameSync(join(second, `${p}.json`), join(kept, `${p}.json`));
  renameSync(join(placing, "decisions.json"), join(second, "decisions.json"));
  tidy(second);
  isNew(second);
  assert.equal(readPart(kept, "transactions").data[0].id, "old");
});
