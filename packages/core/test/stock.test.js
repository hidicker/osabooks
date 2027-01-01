import { test } from "node:test";
import assert from "node:assert/strict";
import { newStockShortfalls, stockAdjustment, stockShortfalls, stockValue, trackStock } from "../dist/index.js";

test("a count is valued at each product's unit cost", () => {
  assert.equal(stockValue({ lines: [{ itemId: "a", quantity: 12, unitCost: 450 }, { itemId: "b", quantity: 2.5, unitCost: 1999 }] }), 5400 + 4998);
});

test("the inventory account goes to the count, the difference to cost of sales", () => {
  assert.deepEqual(stockAdjustment(100000, 80000, "Inventory - 1300", "Cost of Goods Sold - 5000").map((l) => [l.code, l.amount]), [
    ["Inventory - 1300", 20000],
    ["Cost of Goods Sold - 5000", -20000],
  ]);
  assert.deepEqual(stockAdjustment(50000, 80000, "I", "C").map((l) => l.amount), [-30000, 30000]);
  assert.deepEqual(stockAdjustment(5, 5, "I", "C"), []);
});

test("line by line: bought at cost, sold at the average, put back on a return, reset by a count", () => {
  const items = [
    { id: "gnome", name: "Garden gnome", kind: "product", unitCost: 900 },
    { id: "hour", name: "Design hour", kind: "service" },
  ];
  const line = (itemCode, quantity, net) => ({ itemCode, quantity, net, description: "" });
  const docs = [
    { number: "B1", kind: "purchase", issued: "2026-03-01", credit: false, lines: [line("gnome", 10, 9000)] },
    { number: "B2", kind: "purchase", issued: "2026-03-05", credit: false, lines: [line("Garden gnome", 10, 11000)] },
    { number: "INV-1", kind: "sales", issued: "2026-03-10", credit: false, lines: [line("gnome", 4, 10000), line("hour", 2, 19000)] },
    { number: "CN-1", kind: "sales", issued: "2026-03-12", credit: true, lines: [line("gnome", 1, 2500)] },
    { number: "INV-2", kind: "sales", issued: "2026-03-20", credit: false, lines: [line("gnome", 2, 5000)] },
  ];
  const { onHand, costs } = trackStock(items, docs, []);
  // 20 bought for 200.00, average 10.00: 4 out (40.00), 1 back (10.00), 2 out (20.00).
  assert.deepEqual(costs.map((c) => [c.transactionId, c.cost]), [
    ["INV-1:cost", 4000],
    ["CN-1:cost", -1000],
    ["INV-2:cost", 2000],
  ]);
  assert.deepEqual(onHand.get("gnome"), { quantity: 15, value: 15000 });
  assert.equal(onHand.has("hour"), false);

  const counted = trackStock(items, docs, [{ id: "c", date: "2026-03-15", lines: [{ itemId: "gnome", quantity: 16, unitCost: 1000 }] }]);
  assert.deepEqual(counted.onHand.get("gnome"), { quantity: 14, value: 14000 });
});

test("the lines with an amount and no account", async () => {
  const { linesWithoutAccount } = await import("../dist/index.js");
  const line = (accountCode, gross) => ({ description: "", accountCode, taxType: "No GST", net: gross, tax: 0, gross });
  assert.deepEqual(
    linesWithoutAccount({ lines: [line("200", 500), line("", 300), line(" ", 0), line("  ", 20)] }).map((l) => l.gross),
    [300, 20],
  );
});

test("each product's movements, with what is on hand and its worth after each", async () => {
  const { trackStock, stockAsAt, lowStock } = await import("../dist/index.js");
  const items = [
    { id: "beans", name: "Beans 1kg", kind: "product", unitCost: 2_000, reorderAt: 5 },
    { id: "cups", name: "Cups", kind: "product", unitCost: 50, reorderAt: 10 },
    { id: "tea", name: "Tea", kind: "product", unitCost: 100 },
  ];
  const docs = [
    { number: "BILL-1", kind: "purchase", issued: "2026-05-01", credit: false, lines: [{ itemCode: "beans", quantity: 10, net: 20_000, description: "" }, { itemCode: "Cups", quantity: 100, net: 5_000, description: "" }] },
    { number: "INV-1", kind: "sales", issued: "2026-05-10", credit: false, lines: [{ itemCode: "beans", quantity: 6, net: 36_000, description: "" }] },
    { number: "CN-1", kind: "sales", issued: "2026-05-12", credit: true, lines: [{ itemCode: "beans", quantity: 1, net: 6_000, description: "" }] },
  ];
  const counts = [{ id: "c1", date: "2026-05-31", lines: [{ itemId: "cups", quantity: 8, unitCost: 50 }] }];
  const { history, onHand } = trackStock(items, docs, counts);
  assert.deepEqual(history.get("beans").map((m) => [m.date, m.what, m.number, m.quantity, m.value, m.onHand, m.worth]), [
    ["2026-05-01", "Bought", "BILL-1", 10, 20_000, 10, 20_000],
    ["2026-05-10", "Sold", "INV-1", -6, -12_000, 4, 8_000],
    ["2026-05-12", "Returned", "CN-1", 1, 2_000, 5, 10_000],
  ]);
  assert.deepEqual(history.get("cups").map((m) => [m.what, m.quantity, m.onHand]), [["Bought", 100, 100], ["Counted", -92, 8]]);
  // As at a date: after the last movement on or before it.
  assert.deepEqual(stockAsAt(history, "2026-05-11").get("beans"), { quantity: 4, value: 8_000 });
  assert.equal(stockAsAt(history, "2026-04-30").get("beans"), undefined);
  // Low: at or below the reorder point, furthest below first; none set, never low.
  assert.deepEqual(lowStock(items, onHand).map((x) => [x.item.id, x.onHand, x.reorderAt]), [["cups", 8, 10], ["beans", 5, 5]]);
});

test("explicit tracked toggle, SKU lookup, single-item adjustments, per-item accounts, and gross margin", async () => {
  const {
    averageUnitCost,
    findItem,
    formatStockMovementsCsv,
    formatStockValuationCsv,
    grossMarginByItem,
    isTrackedItem,
    trackStock,
  } = await import("../dist/index.js");

  const items = [
    { id: "w1", code: "WGT-01", name: "Widget", kind: "product", tracked: true, unitCost: 1_000, inventoryAccountCode: "630A", cogsAccountCode: "310A", reorderAt: 3 },
    { id: "u1", code: "UNT-01", name: "Untracked widget", kind: "product", tracked: false, unitCost: 500 },
    { id: "s1", code: "SRV-01", name: "Consulting", kind: "service", price: 15_000 },
  ];
  assert.equal(isTrackedItem(items[0]), true);
  assert.equal(isTrackedItem(items[1]), false);
  assert.equal(isTrackedItem(items[2]), false);
  assert.equal(findItem(items, "wgt-01")?.id, "w1");

  const adjustments = [
    { id: "a1", date: "2026-04-01", itemId: "w1", quantityDelta: 10, unitCost: 1_200, reason: "opening", note: "Opening balance" },
    { id: "a2", date: "2026-04-15", itemId: "w1", quantityDelta: -2, reason: "damage", note: "Broken box" },
  ];
  const docs = [
    { number: "INV-10", kind: "sales", issued: "2026-04-10", credit: false, lines: [{ itemCode: "WGT-01", quantity: 4, net: 10_000, description: "Widget" }] },
  ];
  const { onHand, costs, history } = trackStock(items, docs, [], adjustments);

  // 10 opening @ 12.00 = 120.00; 4 sold @ 12.00 = 48.00 (left 6 @ 72.00); 2 damaged @ 12.00 = 24.00 (left 4 @ 48.00).
  assert.deepEqual(onHand.get("w1"), { quantity: 4, value: 4_800 });
  assert.equal(averageUnitCost(onHand.get("w1"), 1_000), 1_200);
  assert.equal(onHand.has("u1"), false);

  const saleCost = costs.find((c) => c.number === "INV-10");
  assert.equal(saleCost?.cost, 4_800);
  assert.equal(saleCost?.inventoryAccountCode, "630A");
  assert.equal(saleCost?.cogsAccountCode, "310A");

  const dmgCost = costs.find((c) => c.transactionId === "stock-adj:a2");
  assert.equal(dmgCost?.cost, 2_400);

  // Opening stock is marked as such and carries no cost of sales account, the
  // product's own included: its other side is the opening equity. Credited to
  // cost of sales, it made the year's cost of sales negative.
  const openingCost = costs.find((c) => c.transactionId === "stock-adj:a1");
  assert.equal(openingCost?.cost, -12_000);
  assert.equal(openingCost?.opening, true);
  assert.equal(openingCost?.cogsAccountCode, undefined);
  assert.equal(dmgCost?.opening, undefined);
  assert.equal(dmgCost?.cogsAccountCode, "310A");

  const gm = grossMarginByItem(
    [{ number: "INV-10", kind: "sales", status: "Sent", issued: "2026-04-10", contact: "Acme", total: 11_500, tax: 1_500, lines: [{ itemCode: "WGT-01", quantity: 4, net: 10_000, tax: 1_500, gross: 11_500, accountCode: "200", taxType: "GST", description: "Widget" }] }],
    items,
    history,
    { from: "2026-04-01", to: "2026-04-30" },
  );
  assert.equal(gm.rows.length, 1);
  assert.equal(gm.rows[0].salesNet, 10_000);
  assert.equal(gm.rows[0].cogs, 4_800);
  assert.equal(gm.rows[0].grossProfit, 5_200);
  assert.equal(gm.rows[0].marginPercent, 52);

  const valCsv = formatStockValuationCsv(items, onHand, "2026-04-30");
  assert.ok(valCsv.includes("WGT-01") && valCsv.includes("48.00"));
  const movCsv = formatStockMovementsCsv(items, history);
  assert.ok(movCsv.includes("Opening") && movCsv.includes("Adjusted") && movCsv.includes("Damaged stock"));
});

// F35: selling stock not on hand is refused, as Xero does.
test("a sale before the stock is bought is a shortfall; one after it is not", () => {
  const items = [{ id: "w", name: "Widget", kind: "product", tracked: true }];
  const bill = { number: "B1", kind: "purchase", issued: "2026-03-10", credit: false, lines: [{ itemCode: "w", quantity: 5, net: 5000, description: "" }] };
  const sale = (issued, quantity) => ({ number: `S-${issued}`, kind: "sales", issued, credit: false, lines: [{ itemCode: "w", quantity, net: 9000, description: "" }] });
  const short = (docs) => stockShortfalls(items, trackStock(items, docs, []).history);
  assert.deepEqual(short([bill, sale("2026-03-12", 5)]), []);
  assert.deepEqual(short([bill, sale("2026-03-01", 2)]).map((s) => [s.date, s.onHand]), [["2026-03-01", -2]]);
  assert.deepEqual(short([bill, sale("2026-03-12", 6)]).map((s) => [s.date, s.onHand]), [["2026-03-12", -1]]);
  // Deleting the bill leaves the sale short.
  assert.equal(short([sale("2026-03-12", 5)]).length, 1);
});

test("a product already short holds changes to no worse", () => {
  const was = [{ itemId: "w", name: "Widget", date: "2026-03-01", onHand: -2, lowest: -2 }];
  assert.deepEqual(newStockShortfalls(was, was), [], "unchanged");
  assert.deepEqual(newStockShortfalls(was, []), [], "fixed");
  assert.equal(newStockShortfalls(was, [{ ...was[0], onHand: -3 }]).length, 1, "shorter the same day");
  assert.equal(newStockShortfalls(was, [{ ...was[0], date: "2026-02-01" }]).length, 1, "short earlier");
  assert.equal(newStockShortfalls([], was).length, 1, "newly short");
  assert.deepEqual(newStockShortfalls(was, [{ ...was[0], date: "2026-04-01" }]), [], "short later, not worse");
  assert.equal(newStockShortfalls(was, [{ ...was[0], lowest: -100 }]).length, 1, "a further sale, later, of stock not there");
});

const widget = [{ id: "w", name: "Widget", kind: "product", tracked: true }];
const wline = (quantity, net) => ({ itemCode: "w", quantity, net, description: "" });

test("stock sent back goes out at cost on hand: none left is worth nothing, the price difference to cost of sales", async () => {
  const { stockWithoutQuantity } = await import("../dist/index.js");
  const docs = [
    { number: "B1", kind: "purchase", issued: "2026-01-01", credit: false, lines: [wline(10, 5000)] },
    { number: "B2", kind: "purchase", issued: "2026-01-02", credit: false, lines: [wline(10, 7000)] },
    { number: "I1", kind: "sales", issued: "2026-01-03", credit: false, lines: [wline(10, 20000)] },
    { number: "C1", kind: "purchase", issued: "2026-01-04", credit: true, lines: [wline(10, 7000)] },
  ];
  const { onHand, costs } = trackStock(widget, docs, []);
  assert.deepEqual(onHand.get("w"), { quantity: 0, value: 0 });
  // The credit note takes 70.00 out of inventory, for stock held at 60.00: 10.00 back in, a gain.
  const back = costs.find((c) => c.number === "C1");
  assert.equal(back.cost, -1000);
  assert.equal(back.kind, "purchase");
  assert.equal(back.transactionId, "bill:C1:cost");
  // Inventory: 50 + 70 bought, 60 sold, 70 credited, and the 10 put back.
  assert.equal(5000 + 7000 - costs.reduce((s, c) => s + c.cost, 0) - 7000, 0);
  // One posted the old way stays as it was posted, and is pointed out.
  const old = trackStock(widget, docs.map((d) => (d.number === "C1" ? { ...d, asPosted: true } : d)), []);
  assert.equal(old.costs.some((c) => c.number === "C1"), false);
  assert.deepEqual(stockWithoutQuantity(widget, old.onHand), [{ itemId: "w", name: "Widget", value: -1000 }]);
  assert.deepEqual(stockWithoutQuantity(widget, onHand), []);
});

test("a customer's return comes back at what it was sold at, not today's average", () => {
  const docs = [
    { number: "B1", kind: "purchase", issued: "2026-01-01", credit: false, lines: [wline(10, 5000)] },
    { number: "I1", kind: "sales", issued: "2026-01-02", credit: false, lines: [wline(3, 9000)] },
    { number: "I2", kind: "sales", issued: "2026-01-02", credit: false, lines: [wline(7, 21000)] },
    { number: "B2", kind: "purchase", issued: "2026-01-03", credit: false, lines: [wline(10, 9000)] },
    { number: "CN1", kind: "sales", issued: "2026-01-04", credit: true, creditsInvoice: "I1", lines: [wline(2, 6000)] },
    { number: "CN2", kind: "sales", issued: "2026-01-05", credit: true, creditsInvoice: "I1", lines: [wline(1, 3000)] },
  ];
  const cost = (docs2, n) => trackStock(widget, docs2, []).costs.find((c) => c.number === n).cost;
  assert.equal(cost(docs, "CN1"), -1000);
  assert.equal(cost(docs, "CN2"), -500);
  // With no invoice named, at the average: 9.00.
  assert.equal(cost(docs.map((d) => ({ ...d, creditsInvoice: undefined })), "CN1"), -1800);
  // More back than that invoice sold: the rest at the average, (90 + 15) / 13 each.
  const more = docs.slice(0, 5).map((d) => (d.number === "CN1" ? { ...d, lines: [wline(4, 12000)] } : d));
  assert.equal(cost(more, "CN1"), -(1500 + 900));
});
