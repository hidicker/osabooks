import test from "node:test";
import assert from "node:assert/strict";
import { auPayLine, auPaygEstimate, contractorTotals, medicareLevy, superGuarantee, superNotHeld, usPayLine, withoutDe4 } from "../dist/index.js";

const ca = { state: "CA" };
const person = { id: "e1", name: "Dana", payFrequency: "biweekly", w4: { status: "single" } };

test("California with no DE 4: single with no allowances, whatever the W-4 says (F80)", () => {
  const line = usPayLine(person, 300_000, "2026-03-13", 0, ca);
  assert.equal(line.stateIncome, 13_401);
  const married = usPayLine({ ...person, w4: { status: "married" } }, 300_000, "2026-03-13", 0, ca);
  assert.equal(married.stateIncome, 13_401);
  assert.equal(withoutDe4(person, ca), true);
  const filed = { ...person, de4: { status: "single", allowances: 1 } };
  assert.equal(usPayLine(filed, 300_000, "2026-03-13", 0, ca).stateIncome, 12_754, "a DE 4 on file is followed");
  assert.equal(withoutDe4(filed, ca), false);
  assert.equal(withoutDe4(person, { state: "TX" }), false);
});

test("extra withholding stops at what is left of the pay, and says what it could not take (F82)", () => {
  const keen = { ...person, w4: { status: "single", extra: 50_000 }, de4: { status: "single", allowances: 0, extra: 5_000 } };
  const line = usPayLine(keen, 30_000, "2026-03-13", 0, ca);
  assert.equal(line.net, 0);
  const parts = line.federal + line.socialSecurity + line.medicare + line.stateIncome + line.stateOther;
  assert.equal(parts, 30_000);
  const taxes = usPayLine({ ...person, de4: { status: "single", allowances: 0 } }, 30_000, "2026-03-13", 0, ca);
  assert.equal(line.extraNotWithheld, 55_000 - taxes.net);
  const roomy = usPayLine(keen, 300_000, "2026-03-13", 0, ca);
  const plain = usPayLine({ ...person, de4: { status: "single", allowances: 0 } }, 300_000, "2026-03-13", 0, ca);
  assert.equal(roomy.federal - plain.federal, 50_000);
  assert.equal(roomy.stateIncome - plain.stateIncome, 5_000);
  assert.equal(roomy.extraNotWithheld, undefined);
  assert.equal(usPayLine(keen, 30_000, "2026-03-13", 0, ca, { federal: 40_000 }).federal, 40_000, "a figure given by hand is left as given");
});

test("one contractor is one contact or tax number, and names that only look alike are pointed out (F87)", () => {
  const paid = (payee, amount) => ({ payee, amount, date: "2026-05-01" });
  const loose = contractorTotals([paid("Jo Ltd", 150_000), paid("JO LIMITED", 150_000), paid("Jot Ltd", 500)], 2026);
  assert.deepEqual(loose.map((t) => [t.payee, t.due, t.dueWithAlike ?? false, t.alike ?? []]), [
    ["Jo Ltd", false, true, ["JO LIMITED"]],
    ["JO LIMITED", false, true, ["Jo Ltd"]],
    ["Jot Ltd", false, false, []],
  ]);
  const one = [{ id: "c1", name: "Jo Ltd", kind: "vendor" }];
  const same = contractorTotals([paid("Jo Ltd", 150_000), paid("JO LTD", 150_000)], 2026, one);
  assert.deepEqual(same, [{ payee: "Jo Ltd", total: 300_000, payments: 2, due: true }]);
  const two = [{ id: "c1", name: "Jo Ltd", kind: "vendor", taxId: "12-3456789" }, { id: "c2", name: "Smith Building", kind: "vendor", taxId: "123456789" }];
  assert.equal(contractorTotals([paid("Jo Ltd", 150_000), paid("Smith Building", 150_000)], 2026, two).length, 1);
  const masked = two.map((c) => ({ ...c, taxId: "***-**-6789" }));
  assert.equal(contractorTotals([paid("Jo Ltd", 150_000), paid("Smith Building", 150_000)], 2026, masked).length, 2);
});

test("super by year, and none worked out for a year not held (F82)", () => {
  assert.equal(superGuarantee(100_000, 0, "2023-07-01"), 11_000);
  assert.equal(superGuarantee(100_000, 0, "2024-06-30"), 11_000);
  assert.equal(superGuarantee(100_000, 0, "2024-07-01"), 11_500);
  assert.equal(superGuarantee(100_000, 0, "2025-07-01"), 12_000);
  assert.equal(superGuarantee(7_000_000, 0, "2024-08-01"), Math.round(6_507_000 * 0.115));
  assert.match(superNotHeld("2023-06-30"), /1 July 2023/);
  assert.throws(() => auPayLine({ id: "a", payFrequency: "weekly", tfnProvided: true, taxFreeThreshold: true }, 100_000, "2023-06-30", 0), RangeError);
});

test("the Medicare levy by each year's own threshold, and no figure before the first held (F87)", () => {
  assert.equal(medicareLevy(2_000_000, 2025), 0);
  assert.equal(medicareLevy(2_722_200, 2025), 0);
  assert.equal(medicareLevy(2_822_200, 2025), 10_000);
  assert.equal(medicareLevy(3_402_750, 2025), 68_055, "the full 2% from here");
  assert.equal(medicareLevy(2_600_000, 2024), 0);
  assert.equal(medicareLevy(5_000_000, 2023), null);
  assert.equal(auPaygEstimate(100_000, { id: "a", payFrequency: "weekly", tfnProvided: true, taxFreeThreshold: true }, "2023-01-05"), null);
});
