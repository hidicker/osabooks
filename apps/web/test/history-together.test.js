import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { readPart, writePart, writeParts } from "../ledger-folder.js";

/** F85, F77: what one press changed is one row in History, saved and undone together. */
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = mkdtempSync(join(tmpdir(), "nzosa-together-"));
const bundle = join(out, "events.mjs");
await build({
  entryPoints: [join(root, "src", "events.ts")], bundle: true, platform: "node", format: "esm", target: ["node20"],
  define: { __NZOSA_EDITION__: '"nz"' }, outfile: bundle, logLevel: "silent",
});
test.after(() => rmSync(out, { recursive: true, force: true }));
const { appendEvent, canReverse, makeEvent, reverse, reverseAlso } = await import(pathToFileURL(bundle).href);

const po = (number, status, billedDocument) => ({ number, status, ...(billedDocument ? { billedDocument } : {}) });
const bill = { kind: "purchase", number: "BILL-1", status: "Draft" };

test("undoing a bill made from an order opens the order again, and leaves other orders alone", () => {
  const event = makeEvent("Sam", "invoice", "draft bill from PO-1", null, bill, "BILL-1", [
    { kind: "purchaseOrders", before: [po("PO-1", "Approved")], after: [po("PO-1", "Billed", "purchase:BILL-1")] },
  ]);
  const other = makeEvent("Sam", "purchaseOrders", "Approved PO-2",
    [po("PO-1", "Billed", "purchase:BILL-1"), po("PO-2", "Draft")], [po("PO-1", "Billed", "purchase:BILL-1"), po("PO-2", "Approved")]);
  const events = appendEvent(appendEvent([], event), other);
  assert.equal(canReverse(events, event).ok, true, "another order's change does not block it");
  const back = reverse({ invoices: [bill], purchaseOrders: [po("PO-1", "Billed", "purchase:BILL-1"), po("PO-2", "Approved")] }, event);
  assert.deepEqual(back.invoices, []);
  assert.deepEqual(back.purchaseOrders, [po("PO-1", "Approved"), po("PO-2", "Approved")]);

  const again = appendEvent(events, makeEvent("Ana", "purchaseOrders", "x", [po("PO-1", "Billed")], [po("PO-1", "Cancelled")]));
  assert.equal(canReverse(again, event).ok, false, "a later change to the same order does");
  assert.match(canReverse(again, event).why, /Ana/);
});

test("a voided document still gives back what came with it", () => {
  const event = makeEvent("", "invoice", "from time", null, bill, "BILL-1", [
    { kind: "time", before: [{ id: "a", hours: 2 }], after: [{ id: "a", hours: 2, invoice: "BILL-1" }] },
  ]);
  const back = reverseAlso({ invoices: [bill], timeEntries: [{ id: "a", hours: 2, invoice: "BILL-1" }, { id: "b", hours: 1 }] }, event);
  assert.equal(back.invoices.length, 1);
  assert.deepEqual(back.timeEntries, [{ id: "a", hours: 2 }, { id: "b", hours: 1 }]);
});

test("an asset's sale and its proceeds are undone as one", () => {
  const event = makeEvent("", "assets", "sold", [{ number: "FA-1", disposed: null }], [{ number: "FA-1", disposed: "2026-05-01" }], undefined, [
    { kind: "disposal", targetId: "FA-1", before: null, after: 5000 },
  ]);
  const back = reverse({ assets: [{ number: "FA-1", disposed: "2026-05-01" }], assetProceeds: { "FA-1": 5000, "FA-2": 1 } }, event);
  assert.equal(back.assets[0].disposed, null);
  assert.deepEqual(back.assetProceeds, { "FA-2": 1 });
});

test("repeating invoices once recorded as an invoice are not put among the invoices", () => {
  const was = { id: "s", frequency: "monthly", active: true };
  const event = makeEvent("", "invoice", "Paused", [was], [{ ...was, active: false }]);
  const back = reverse({ invoices: [bill], recurring: [{ ...was, active: false }] }, event);
  assert.deepEqual(back.invoices, [bill]);
  assert.deepEqual(back.recurring, [was]);
});

test("several parts are written to the folder together, or not at all", () => {
  const folder = mkdtempSync(join(tmpdir(), "osabooks-parts-"));
  try {
    assert.deepEqual(writeParts(folder, [
      { part: "assets", data: [{ number: "FA-1" }], version: 0 },
      { part: "decisions", data: { assetProceeds: { x: 1 } }, version: 0 },
    ]), { ok: true, versions: [1, 1] });
    writePart(folder, "decisions", { assetProceeds: { x: 2 } }, 1);
    const refused = writeParts(folder, [
      { part: "assets", data: [{ number: "FA-1", disposed: "2026-05-01" }], version: 1 },
      { part: "decisions", data: { assetProceeds: { x: 1, "FA-1": 5000 } }, version: 1 },
    ]);
    assert.equal(refused.ok, false);
    assert.equal(refused.part, "decisions");
    assert.equal(readPart(folder, "assets").version, 1, "the first part was not written either");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
