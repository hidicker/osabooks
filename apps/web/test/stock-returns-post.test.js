import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

/**
 * Stock returns through the save that posts them: what goes back to a supplier
 * leaves at cost on hand, what a customer returns comes back at its own cost,
 * and a return posted before that keeps the value it was posted at.
 */
const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const bundled = await build({
  stdin: {
    contents: `export { state } from "./state.js"; export { stockTracked, syncBankAndDocumentChangesToPosted, resetPostedSyncBaseline, derivedJournalsNow } from "./books.js"; export { migrateBookToPosted } from "./posted-gl.js"; export { activeEntries } from "@nzosa/core";`,
    resolveDir: src,
    loader: "ts",
  },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], conditions: ["import"], write: false, logLevel: "silent",
});
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const app = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].contents).toString("base64")}`);

const chart = [
  { code: "610", name: "Accounts Receivable", type: "Accounts Receivable" },
  { code: "800", name: "Accounts Payable", type: "Accounts Payable" },
  { code: "630", name: "Inventory", type: "Inventory" },
  { code: "310", name: "Cost of Goods Sold", type: "Direct Costs" },
  { code: "200", name: "Sales", type: "Revenue" },
];
const doc = (number, kind, issued, quantity, net) => ({
  number, kind, contact: kind === "sales" ? "Kea" : "Tui", reference: "", issued, due: null, total: net, tax: 0, paid: 0, outstanding: net, currency: "NZD", status: "Awaiting Payment",
  lines: [{ description: "Widget", accountCode: kind === "sales" ? "200" : "630", taxType: "No GST", itemCode: "w", quantity, net, tax: 0, gross: net }],
});
const start = [doc("B1", "purchase", "2026-01-01", 10, 5000), doc("B2", "purchase", "2026-01-02", 10, 7000), doc("I1", "sales", "2026-01-03", 10, 20000)];

function open(invoices) {
  const ledger = { ...app.state.ledger, transactions: [], chart, invoices, items: [{ id: "w", name: "Widget", kind: "product", tracked: true }] };
  app.state.chart = chart;
  app.state.ledger = ledger;
  const moved = app.migrateBookToPosted(ledger, app.derivedJournalsNow());
  assert.equal(moved.parityOk, true);
  app.state.ledger = moved.ledger;
  app.resetPostedSyncBaseline(moved.ledger);
}
const save = (change) => {
  app.state.ledger = app.syncBankAndDocumentChangesToPosted({ ...app.state.ledger, ...change });
};
const inventory = () =>
  app.activeEntries(app.state.ledger.posted).flatMap((e) => e.lines).filter((l) => l.accountCode === "630").reduce((s, l) => s + l.amount, 0);
const held = () => app.stockTracked().onHand.get("w");

test("sent back to the supplier, none on hand is worth nothing, in the stock and in the ledger", () => {
  open(start);
  assert.deepEqual([held().value, inventory()], [6000, 6000]);
  save({ invoices: [...start, doc("C1", "purchase", "2026-01-04", 10, -7000)] });
  assert.deepEqual(held(), { quantity: 0, value: 0 });
  assert.equal(inventory(), 0);
});

test("a customer's return takes its invoice's cost once it is linked to it", () => {
  const later = doc("B3", "purchase", "2026-01-04", 10, 9000);
  open([...start, later]);
  const note = doc("CN1", "sales", "2026-01-05", 2, -4000);
  save({ invoices: [...start, later, note] });
  // At the average, 15000 / 20: linked, at the 6.00 each it was sold at.
  assert.equal(inventory(), 15000 + 1500);
  save({ creditNotes: { "sales:CN1": "sales:I1" } });
  assert.equal(inventory(), 15000 + 1200);
  assert.equal(held().value, inventory());
  // Nothing posted was changed in place: the first cost is reversed.
  assert.ok(Object.keys(app.state.ledger.posted.reversals).length > 0);
});

test("a return posted before goods went back at cost keeps its posted value", () => {
  open([...start, doc("C1", "purchase", "2026-01-04", 10, -7000)]);
  // As the older release left it: the credit note's own entry and no price difference.
  const posted = app.state.ledger.posted;
  const entries = Object.fromEntries(Object.entries(posted.entries).filter(([, e]) => !/Price difference on stock/.test(e.narration)));
  app.state.ledger = { ...app.state.ledger, posted: { ...posted, entries } };
  app.resetPostedSyncBaseline(app.state.ledger);
  assert.equal(inventory(), -1000);
  assert.equal(held().value, inventory());
  save({ invoices: [...app.state.ledger.invoices, doc("B4", "purchase", "2026-02-01", 1, 500)] });
  assert.equal(held().value, inventory(), "saving something else does not move it");
});
