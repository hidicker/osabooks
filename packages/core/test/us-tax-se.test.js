import test from "node:test";
import assert from "node:assert/strict";
import { selfEmploymentTax, usIncomeTaxSingle } from "../dist/index.js";

test("self-employment tax: 92.35% of the earnings, 12.4% to the wage base and 2.9% on all", () => {
  const se = selfEmploymentTax(6_200_000, 2026);
  assert.equal(se.taxable, 5_725_700);
  assert.equal(se.socialSecurity, 709_987);
  assert.equal(se.medicare, 166_045);
  assert.equal(se.total, 876_032);
  assert.equal(se.deduction, 438_016);
});

test("nothing under $400, and the social security part stops at the wage base", () => {
  assert.equal(selfEmploymentTax(39_999, 2026).total, 0);
  const high = selfEmploymentTax(30_000_000, 2026);
  assert.equal(high.socialSecurity, Math.round(18_450_000 * 0.124));
  assert.ok(high.additionalMedicare > 0);
  assert.equal(selfEmploymentTax(1_000_000, 2019), null);
});

test("federal income tax for a single filer: the standard deduction, then the brackets", () => {
  const t = usIncomeTaxSingle(5_000_000, 2026);
  assert.equal(t.taxableIncome, 3_390_000);
  assert.equal(t.tax, 382_000);
  assert.equal(usIncomeTaxSingle(1_000_000, 2026).tax, 0);
  assert.equal(usIncomeTaxSingle(5_000_000, 2000), null);
});

test("2027 self-employment tax uses $192,300 Social Security wage base and returns null for 2028", () => {
  const high = selfEmploymentTax(30_000_000, 2027);
  assert.equal(high.socialSecurity, Math.round(19_230_000 * 0.124));
  assert.equal(high.socialSecurity, 2_384_520);
  assert.ok(high.additionalMedicare > 0);
  assert.equal(selfEmploymentTax(1_000_000, 2028), null);
});

test("2027 federal income tax for a single filer (Rev. Proc. 2026-35)", () => {
  // $16,600 standard deduction; $50,000 gross -> $33,400 taxable: 12,800*10% + 20,600*12% = 1,280 + 2,472 = $3,752.
  const t = usIncomeTaxSingle(5_000_000, 2027);
  assert.equal(t.standardDeduction, 1_660_000);
  assert.equal(t.taxableIncome, 3_340_000);
  assert.equal(t.tax, 375_200);
  // $100,000 taxable ($116,600 gross): 1,280 + 4,707 + (100,000 - 52,025)*22% = 5,987 + 10,554.50 = $16,541.50.
  assert.equal(usIncomeTaxSingle(11_660_000, 2027).tax, 1_654_150);
  // Top 37% bracket boundary: $661,375 taxable -> $199,237.75 (matches Pub 15-T).
  assert.equal(usIncomeTaxSingle(66_137_500 + 1_660_000, 2027).tax, 19_923_775);
  assert.equal(usIncomeTaxSingle(5_000_000, 2028), null);
});
