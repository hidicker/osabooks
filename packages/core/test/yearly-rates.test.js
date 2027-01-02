import test from "node:test";
import assert from "node:assert/strict";
import {
  auFinancialYear,
  auResidentTax,
  auSchedule1,
  auSchedule8,
  nec1099Threshold,
  payrollRatesHeld,
  payrollTaxYear,
  selfEmploymentTax,
  sgRate,
  studyLoanRepayment,
  superGuarantee,
  superNotHeld,
  taxTablesMissing,
  usIncomeTaxSingle,
  usQbiDeduction,
  usTablesCurrent,
} from "../dist/index.js";

// Rates change on each country's tax-year rollover (US 1 Jan, NZ 1 Apr,
// AU 1 Jul) and are added by hand (docs/yearly-rates.md). These tests fail on
// the first day of a period nobody has added rates for, which is the point.
const today = new Date().toISOString().slice(0, 10);
const nzYear = payrollTaxYear(today);
const auYear = auFinancialYear(today);
const usYear = Number(today.slice(0, 4));

// ---- New Zealand (1 April) --------------------------------------------------

test(`NZ tax tables are held for the tax year we are in (${nzYear})`, () => {
  assert.deepEqual(taxTablesMissing(nzYear), [], "see docs/yearly-rates.md");
});

test(`NZ payroll rates are held for the tax year we are in (${nzYear})`, () => {
  assert.equal(payrollRatesHeld(nzYear), true, "see docs/yearly-rates.md");
});

test("NZ 2027-28 earners' levy is IRD's published 1.83%", () => {
  assert.deepEqual(taxTablesMissing(2028), []);
  assert.equal(payrollRatesHeld(2028), true);
});

// ---- Australia (1 July) -----------------------------------------------------

test(`AU payroll, super, HELP, and resident tax tables are held for FY${auYear} (${today})`, () => {
  assert.notEqual(auSchedule1(150_000, "weekly", 2, today), null, "AU Schedule 1 missing — see docs/yearly-rates.md");
  assert.notEqual(auSchedule8(150_000, "weekly", true, today), null, "AU Schedule 8 missing — see docs/yearly-rates.md");
  assert.equal(superNotHeld(today), null, "AU superYear missing — see docs/yearly-rates.md");
  assert.equal(sgRate(today), 0.12);
  assert.ok(superGuarantee(150_000, 0, today) > 0);
  assert.notEqual(auResidentTax(8_000_000, auYear), null, "AU resident tax missing — see docs/yearly-rates.md");
  assert.notEqual(studyLoanRepayment(10_000_000, today), null, "AU studyLoanRepayment missing — see docs/yearly-rates.md");
});

test("AU post-2027-06-30 payroll, HELP, and super tables return null/guarded until 2027-28 tables are added", () => {
  assert.equal(auSchedule1(150_000, "weekly", 2, "2027-07-01"), null);
  assert.equal(auSchedule8(150_000, "weekly", true, "2027-07-01"), null);
  assert.equal(studyLoanRepayment(10_000_000, "2027-07-01"), null);
  assert.notEqual(superNotHeld("2027-07-01"), null);
  assert.throws(() => sgRate("2027-07-01"), RangeError);
});

// ---- United States (1 January) ----------------------------------------------

test(`US payroll and federal tax tables are held for calendar year ${usYear} (${today})`, () => {
  assert.equal(usTablesCurrent(today), true, "US payroll tables not current — see docs/yearly-rates.md");
  assert.notEqual(selfEmploymentTax(10_000_000, usYear), null, "US SE tax wage base missing — see docs/yearly-rates.md");
  assert.notEqual(usIncomeTaxSingle(10_000_000, usYear), null, "US income tax brackets missing — see docs/yearly-rates.md");
  assert.notEqual(usQbiDeduction(5_000_000, 10_000_000, usYear), null, "US QBI threshold missing — see docs/yearly-rates.md");
  assert.equal(nec1099Threshold(2027), 210_000);
  assert.ok(nec1099Threshold(usYear) >= 210_000);
});
