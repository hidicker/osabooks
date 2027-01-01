import test from "node:test";
import assert from "node:assert/strict";
import { depreciationWithCatchUps, postDepreciation } from "../dist/index.js";

// What a depreciation run posts when dates already posted have since changed.

const END = "2026-03-31";
const charge = (ending, amount, date = END) =>
  postDepreciation({ name: "Vehicles", expenseCode: `416${ending}`, expenseName: "Depreciation", accumulatedCode: `741${ending}`, accumulatedName: "Accumulated", amount, date });
const ledger = (...journals) => ({
  version: 1, migratedAt: "2025-01-01T00:00:00Z", nextSeq: journals.length + 1, reversals: {},
  entries: Object.fromEntries(journals.map((j, i) => [`e${i}`, { ...j, id: `e${i}`, seq: i + 1, sourceRef: j.transactionId, postedAt: "" }])),
});
const run = (due, posted, year) =>
  depreciationWithCatchUps(due, ledger(...posted), {
    asAt: "2027-01-02", yearEndOf: (d) => (d.slice(5) > "03-31" ? `${Number(d.slice(0, 4)) + 1}-03-31` : `${d.slice(0, 4)}-03-31`),
    ...(year ? { locks: { year } } : {}),
  });
// As the run does: what is already posted under its own name is not posted again.
const fresh = (out, posted) => out.filter((j) => !posted.some((p) => p.transactionId === j.transactionId));
const balances = (journals) => {
  const sums = {};
  for (const j of journals) for (const l of j.lines) sums[l.accountCode] = (sums[l.accountCode] ?? 0) + l.amount;
  return Object.fromEntries(Object.entries(sums).filter(([, v]) => v !== 0).sort());
};

test("nothing changed posts nothing, locked or not", () => {
  const posted = [charge("A", 5000)];
  assert.deepEqual(fresh(run([charge("A", 5000)], posted, END), posted), []);
  assert.deepEqual(fresh(run([charge("A", 5000)], posted), posted), []);
});

test("an asset given to its right entity: an open year is put right", () => {
  const posted = [charge("A", 5000)];
  const more = fresh(run([charge("B", 5000)], posted), posted);
  assert.deepEqual(balances([...posted, ...more]), { "416B": 5000, "741B": -5000 });
  assert.ok(more.every((j) => j.date === END));
});

test("and a locked year stays as it was filed, with nothing taken back into an open one", () => {
  const posted = [charge("A", 5000)];
  assert.deepEqual(fresh(run([charge("B", 5000)], posted, END), posted), []);
  const two = [charge("A", 8000)];
  assert.deepEqual(fresh(run([charge("A", 3000), charge("B", 5000)], two, END), two), [], "one of two moved");
});

test("a locked year whose charge also changed is caught up whole on the first open day, once", () => {
  const posted = [charge("A", 5000)];
  const due = [charge("B", 6000)];
  const more = fresh(run(due, posted, END), posted);
  assert.ok(more.length > 0 && more.every((j) => j.date === "2026-04-01"));
  assert.deepEqual(balances([...posted, ...more]), { "416B": 6000, "741B": -6000 });
  const after = [...posted, ...more];
  assert.deepEqual(fresh(run(due, after, END), after), [], "a second run adds nothing");
});

test("an asset added late to a locked date is caught up as before", () => {
  const posted = [charge("A", 5000)];
  const more = fresh(run([charge("A", 7000)], posted, END), posted);
  assert.equal(more.length, 1);
  assert.equal(more[0].date, "2026-04-01");
  assert.deepEqual(balances(more), { "416A": 2000, "741A": -2000 });
});
