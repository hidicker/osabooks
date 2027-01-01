import test from "node:test";
import assert from "node:assert/strict";
import { assetAccounts, assetsWithoutAccounts, depreciationJournals, disposalJournals, vehicleAdjustment } from "../dist/index.js";

// Whose an asset is, is saved on it. Grouped by type and matched by name, two
// entities' vans were one charge, posted to whichever account came first.

const account = (code, name, type = "Fixed Asset") => ({ code, name, type, taxCode: "", description: "" });
const CHART = [
  account("710A", "Motor Vehicles"),
  account("711A", "Less Accumulated Depreciation on Motor Vehicles"),
  account("416A", "Depreciation", "Expense"),
  account("710B", "Motor Vehicles"),
  account("711B", "Less Accumulated Depreciation on Motor Vehicles"),
  account("416B", "Depreciation", "Expense"),
  account("470B", "Loss on Sale of Fixed Assets", "Expense"),
];
const van = (number, entity, extra = {}) => ({
  number, name: `Van ${number}`, type: "Motor Vehicles", status: "Registered",
  purchased: "2025-04-01", depreciationFrom: "2025-04-01", cost: 1000000,
  rate: 20, method: "Straight Line", averaging: "Full Month", disposed: null,
  ...(entity === undefined ? {} : {
    entityId: entity.toLowerCase(), assetAccountCode: `710${entity}`,
    depreciationAccountCode: `416${entity}`, accumulatedDepreciationAccountCode: `711${entity}`,
  }),
  ...extra,
});
const transactions = [{ id: "t", date: "2025-06-01", account: "090", amount: 1, source: {} }];
const totals = (journals) => {
  const out = {};
  for (const j of journals) for (const l of j.lines) out[l.accountCode] = (out[l.accountCode] ?? 0) + l.amount;
  return out;
};

test("two entities' assets of one type each post to their own entity", () => {
  const journals = depreciationJournals({ assets: [van("1", "A"), van("2", "B", { cost: 500000 })], transactions, chart: CHART });
  assert.deepEqual(totals(journals), { "416A": 200000, "711A": -200000, "416B": 100000, "711B": -100000 });
  assert.equal(new Set(journals.map((j) => j.transactionId)).size, 2, "each under its own name");
});

test("month by month too, and the months come to the year", () => {
  const assets = [van("1", "A"), van("2", "B")];
  const monthly = depreciationJournals({ assets, transactions, chart: CHART, today: "2026-03-31" });
  const t = totals(monthly);
  assert.equal(t["416A"], t["416B"]);
  assert.equal(monthly.length, 22, "eleven months each");
});

test("an account the entity does not have is said, and nothing is posted for that asset", () => {
  const short = van("2", "B", { accumulatedDepreciationAccountCode: undefined });
  const gone = van("3", "B", { depreciationAccountCode: "999" });
  const journals = depreciationJournals({ assets: [van("1", "A"), short, gone], transactions, chart: CHART });
  assert.deepEqual(totals(journals), { "416A": 200000, "711A": -200000 });
  assert.deepEqual(
    assetsWithoutAccounts([van("1", "A"), short, gone], CHART).map((o) => [o.asset.number, o.missing]),
    [["2", ["accumulated"]], ["3", ["expense"]]],
  );
});

test("land is not asked for depreciation accounts", () => {
  const land = van("4", "B", { method: "No Depreciation", rate: 0, depreciationAccountCode: undefined, accumulatedDepreciationAccountCode: undefined });
  assert.deepEqual(assetAccounts(land, CHART).missing, []);
});

test("an asset that does not say whose it is posts as it did", () => {
  const journals = depreciationJournals({ assets: [van("1"), van("2")], transactions, chart: CHART });
  assert.deepEqual(totals(journals), { "416A": 400000, "711A": -400000 });
});

test("a sale leaves from the accounts its depreciation went to", () => {
  const sold = van("2", "B", { disposed: "2025-10-01", status: "Disposed" });
  const [journal] = disposalJournals({ assets: [van("1", "A"), sold], proceeds: { 2: 900000 }, transactions, chart: CHART });
  assert.deepEqual(totals([journal]), { "710B": -100000, "470B": 100000 });
});

test("a vehicle's private use takes in its own class and its own entity only", () => {
  const dep = (code, type, amount) => ({
    transactionId: `depreciation:${code}:2026-03-31`, date: "2026-03-31", narration: `Depreciation — ${type}`, source: "depreciation", taxBasis: "both",
    lines: [
      { accountCode: code, accountName: "Depreciation", amount, taxType: "NONE", description: type },
      { accountCode: "711", accountName: "Accumulated", amount: -amount, taxType: "NONE", description: type },
    ],
  });
  const use = { entityId: "a", year: 2026, businessPercent: 50, logbookFrom: "2025-04-01", accounts: [], assetTypes: ["Vehicles"], counterCode: "980" };
  const entityOf = (code) => ({ "416A": "a", "416B": "b" })[code];
  const result = vehicleAdjustment(use, [
    dep("416A", "Vehicles", 100000), dep("416B", "Vehicles", 300000), dep("416A", "Motor Vehicles", 700000),
    { ...dep("416A", "Vehicles", 20000), narration: "Depreciation catch-up for 2026-02-28 — Vehicles" },
  ], { entityOf });
  assert.deepEqual(result.byAccount.map((a) => [a.code, a.privateShare]), [["416A", 60000]]);
});
