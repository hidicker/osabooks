import test from "node:test";
import assert from "node:assert/strict";
import {
  companyIncomeTax, formatChartOfAccounts, grantLineKind, grantPosition, grantReportRows, namePartsOf, namePartsToKeep, nzPaymentFile,
  ownerRentalSchedule, parseChartOfAccounts, rentalSchedule, suggestGrantLineKind, vehicleAdjustment,
} from "../dist/index.js";

test("RWT beyond the company's tax is kept and explained (F71)", () => {
  const tax = companyIncomeTax({ taxableProfit: 600_000, taxCredits: 200_000 });
  assert.equal(tax.tax, 168_000);
  assert.equal(tax.residualIncomeTax, 0);
  assert.equal(tax.excessCredits, 32_000);
  assert.ok(tax.notes.some((n) => /\$320\.00 more than the tax.*refunded/.test(n)));
  assert.equal(companyIncomeTax({ taxableProfit: 600_000, taxCredits: 100_000 }).excessCredits, 0);
});

test("a grant's refunds and money given back are told apart (F76)", () => {
  const line = (id, date, amount, otherParty) => ({ id, date, amount, otherParty, particulars: "", reference: "", account: "x" });
  const lines = [
    line("a", "2026-04-01", 1_000_000, "AOTEA TRUST"),
    line("b", "2026-05-01", -200_000, "RIMU SPORTS"),
    line("c", "2026-05-20", 50_000, "Rimu Sports"),
    line("d", "2026-12-01", -850_000, "AOTEA TRUST BOARD"),
  ];
  const links = { a: "g", b: "g", c: "g", d: "g" };
  const grant = { id: "g", entityId: "e", funder: "Aotea Trust", purpose: "Gear", amount: 1_000_000, conditional: true };
  const before = grantPosition(grant, links, lines, "2027-03-31");
  assert.equal(before.received, 1_050_000, "links made before go by direction, as they did");
  const lineKinds = {};
  for (const l of lines) lineKinds[l.id] = suggestGrantLineKind(grant, l, [{ who: "RIMU SPORTS" }]);
  assert.deepEqual(lineKinds, { a: "grant", b: "spending", c: "refund", d: "returned" });
  const p = grantPosition({ ...grant, lineKinds }, links, lines, "2027-03-31");
  assert.deepEqual([p.received, p.spent, p.returned, p.held, p.awaiting], [1_000_000, 150_000, 850_000, 0, 0]);
  const flat = grantReportRows(p, "Club", "2027-03-31").map((r) => r.join("|"));
  for (const row of ["Received|10000.00", "Spent|1500.00", "Given back to the funder|8500.00", "Held for this grant|0.00", "|2026-05-20|Rimu Sports|Refund|-500.00", "|2026-12-01|AOTEA TRUST BOARD|8500.00"]) {
    assert.ok(flat.includes(row), row);
  }
  assert.equal(grantLineKind({ ...grant, lineKinds: { a: "spending" } }, lines[0]), "grant", "money in is never spending");
});

test("an account called Mortgage is asked about, and a confirmed heading gets the interest limit (F77)", () => {
  const entity = { id: "h", name: "17 Rimu Lane", kind: "residential", owners: [{ name: "Ana", percent: 100 }] };
  const report = { income: [{ code: "Rent - 1", net: 3_000_000 }], expenses: [{ code: "Mortgage - 2", net: -1_000_000 }] };
  const name = (c) => c.split(" - ")[0];
  const open = rentalSchedule(entity, report, name);
  assert.equal(open.expenses[0].heading, "other");
  assert.equal(open.expenses[0].askIfInterest, true);
  const unsaid = ownerRentalSchedule(open, "Ana", 2025);
  assert.equal(unsaid.totalExpenses, 1_000_000);
  assert.ok(unsaid.notes.some((n) => /Mortgage.*sounds like a loan/.test(n)));
  const said = rentalSchedule(entity, report, name, () => "interest");
  assert.equal(said.expenses[0].askIfInterest, undefined);
  assert.equal(ownerRentalSchedule(said, "Ana", 2025).totalExpenses, 800_000);
  const no = rentalSchedule(entity, report, name, () => "other");
  assert.equal(no.expenses[0].askIfInterest, undefined, "asked once");
});

test("a confirmed rental heading goes out and comes back with the chart", () => {
  const chart = [{ code: "2", name: "Mortgage", type: "Expense", taxCode: "No GST", description: "", rentalHeading: "interest" }];
  assert.equal(parseChartOfAccounts(formatChartOfAccounts(chart)).accounts[0].rentalHeading, "interest");
});

test("kilometre rates use the exact share, and round it only to show (F82)", () => {
  const use = { entityId: "e1", year: 2026, businessPercent: 0, logbookFrom: "2025-05-01", accounts: ["449"], counterCode: "980", method: "kilometre", businessKm: 10_000, totalKm: 30_000, rates: { tier1: 117, tier2: 37 } };
  const result = vehicleAdjustment(use, []);
  const claim = result.journal.lines.find((l) => l.description === "Kilometre-rate claim").amount;
  assert.equal(claim, Math.round((14_000 * 117 + 16_000 * 37) / 3));
  assert.equal(result.businessPercent, 33.3);
  assert.match(result.journal.narration, /33\.3%/);
});

test("a bank file is not made for a day gone, or for nobody (F82)", () => {
  const base = { checkAccounts: false, format: "bnz", from: "02-0100-0123456-000", payer: "Kea", created: "2026-10-25" };
  const pay = [{ name: "Rimu", account: "02-0100-0123456-001", amount: 100 }];
  assert.throws(() => nzPaymentFile({ ...base, due: "2026-10-24", payments: pay }), /has gone/);
  assert.throws(() => nzPaymentFile({ ...base, due: "2026-10-25", payments: [] }), /nobody to pay/);
  assert.equal(nzPaymentFile({ ...base, due: "2026-10-25", payments: pay }).count, 1);
});

test("an employee's name parts follow a new name unless they say something more", () => {
  const split = { first: "Ana", middle: "", last: "Rimu" };
  assert.deepEqual(namePartsToKeep("Ana Rimu", split), {});
  const renamed = { id: "a", name: "Ana Kauri", details: namePartsToKeep("Ana Rimu", split) };
  assert.equal(namePartsOf(renamed).last, "Kauri");
  const fuller = namePartsToKeep("Ana Rimu", { first: "Anahera", middle: "Mere", last: "Rimu" });
  assert.equal(namePartsOf({ id: "a", name: "Ana Rimu", details: fuller }).middle, "Mere");
  const dropped = namePartsToKeep("Ana Mere Rimu", split);
  assert.equal(namePartsOf({ id: "a", name: "Ana Mere Rimu", details: dropped }).middle, "", "a middle name taken out stays out");
});
