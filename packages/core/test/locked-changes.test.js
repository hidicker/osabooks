import assert from "node:assert/strict";
import test from "node:test";
import { furthestLocks, lockBroken, lockedDifferences, lockedFigures } from "../dist/index.js";

test("the furthest each lock has reached is kept", () => {
  assert.deepEqual(furthestLocks({ year: "2025-03-31", gst: "2025-05-31" }, { year: "2024-03-31" }), {
    year: "2025-03-31",
    gst: "2025-05-31",
  });
  assert.deepEqual(furthestLocks(undefined, { gst: "2025-07-31" }), { gst: "2025-07-31" });
  assert.deepEqual(furthestLocks(undefined, undefined), {});
});

test("what moved in a locked year is said account by account, and a return box by box", () => {
  const journal = (amount) => ({
    transactionId: "t1", date: "2025-03-10", narration: "", source: "bank", taxBasis: "payments",
    lines: [
      { accountCode: "429", accountName: "General", amount, taxType: "NONE" },
      { accountCode: "090", accountName: "Bank", amount: -amount, taxType: "NONE" },
    ],
  });
  const ret = (box5) => ({ period: { from: "2025-02-01", to: "2025-03-31" }, boxes: { box5, box6: 0 } });
  const locks = { year: "2025-03-31", gst: "2025-03-31" };
  const before = lockedFigures(locks, [journal(10000)], [ret(23000)]);
  const after = lockedFigures(locks, [journal(15000)], [ret(34500)]);
  assert.deepEqual(lockedDifferences(before, after), [
    "2025-03-10 090: -100.00 to -150.00",
    "2025-03-10 429: 100.00 to 150.00",
    "GST return 2025-02-01 to 2025-03-31: Box 5 230.00 to 345.00",
  ]);
  assert.deepEqual(lockedDifferences(before, before), []);
});

test("each entity's GST return is held to, and named when it would move", () => {
  const locks = { gst: "2026-03-31" };
  const ret = (id, name, box11, from = "2026-02-01") => ({ period: { from, to: "2026-03-31" }, boxes: { box11, box15: -box11 }, ...(id === "" ? {} : { entity: { id, name } }) });
  const books = (kea, matai) => lockedFigures(locks, [], [ret("", "", kea + matai), ret("e 1", "Kea Coffee", kea), ret("e:2", "4 Matai Street", matai, "2025-10-01")]);
  const before = books(30000, 10000);
  const after = books(18750, 21250);
  assert.equal(lockBroken(locks, before, after), "That would change GST returns of Kea Coffee and 4 Matai Street up to 2026-03-31, which are locked as filed.");
  assert.deepEqual(lockedDifferences(before, after), [
    "GST return of Kea Coffee 2026-02-01 to 2026-03-31: Box 11 300.00 to 187.50, Box 15 -300.00 to -187.50",
    "GST return of 4 Matai Street 2025-10-01 to 2026-03-31: Box 11 100.00 to 212.50, Box 15 -100.00 to -212.50",
  ]);
  assert.equal(lockBroken(locks, before, books(30000, 10000)), null);
});

test("adding an entity with nothing filed, or renaming one, changes no return", () => {
  const locks = { gst: "2026-03-31" };
  const ret = (id, name, box11) => ({ period: { from: "2026-02-01", to: "2026-03-31" }, boxes: { box11 }, entity: { id, name } });
  const before = lockedFigures(locks, [], [ret("a", "Kea", 100)]);
  assert.equal(lockBroken(locks, before, lockedFigures(locks, [], [ret("a", "Kea Ltd", 100), ret("b", "New", 0)])), null);
});
