import test from "node:test";
import assert from "node:assert/strict";
import { asksIfNonDeductible, instalmentRateOn, ir3Return, withInstalmentRate } from "../dist/index.js";

test("no GST on an expense asks if it is deductible, unless its sub-type already says", () => {
  const account = { code: "430", name: "Sponsorship", type: "Expense" };
  assert.equal(asksIfNonDeductible(account), true);
  assert.equal(asksIfNonDeductible({ ...account, detailType: "standard" }), true, "the demo's accounts are confirmed as standard");
  assert.equal(asksIfNonDeductible({ ...account, detailType: "non_deductible_expense" }), false);
  assert.equal(asksIfNonDeductible({ ...account, name: "Fines" }), true);
  for (const type of ["Revenue", "Fixed Asset", "Bank", "Equity"]) assert.equal(asksIfNonDeductible({ ...account, type }), false, type);
});

test("a new PAYG instalment rate leaves earlier quarters as they were", () => {
  let rates = withInstalmentRate([], "2026-01-01", 4.5);
  rates = withInstalmentRate(rates, "2025-07-01", 3);
  rates = withInstalmentRate(rates, "2026-01-01", 5);
  assert.deepEqual(rates, [{ from: "2025-07-01", rate: 3 }, { from: "2026-01-01", rate: 5 }]);
  assert.equal(instalmentRateOn(rates, "2025-04-01"), null);
  assert.equal(instalmentRateOn(rates, "2025-10-01"), 3);
  assert.equal(instalmentRateOn(rates, "2026-04-01"), 5);
  assert.deepEqual(withInstalmentRate(rates, "2026-01-01", null), [{ from: "2025-07-01", rate: 3 }]);
});

test("the IR3's credits add up to its residual income tax, earners' levy apart", () => {
  const r = ir3Return({ owner: "A", year: 2026, rentals: [], extras: [
    { owner: "A", year: 2026, category: "salary", source: "Job", gross: 8_000_000, credits: 1_800_000 },
    { owner: "A", year: 2026, category: "dividends", source: "Co", gross: 100_000, credits: 5_000, imputation: 28_000 },
  ] });
  const box = (id) => r.boxes.find((b) => b.box === id)?.amount ?? 0;
  assert.ok(box("11A") > box("11E"), "PAYE holds the levy");
  assert.equal(box("36") - box("14") - box("33") - box("21A"), box("36A"));
});
