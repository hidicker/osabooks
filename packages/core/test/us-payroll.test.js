import { test } from "node:test";
import assert from "node:assert/strict";
import {
  californiaWithholding,
  federalWithholding,
  grossBefore,
  payrollRegisterJournal,
  usNextPeriod,
  usPayLine,
  usPayRunAsPayday,
  w2Figures,
} from "../dist/index.js";

// Publication 15-T (2026), Worksheet 1A, worked by hand from the annual tables.
test("federal withholding, 2020 and later W-4", () => {
  // Single, biweekly $2,000: 52,000 - 8,600 = 43,400; 1,240 + 12% of 23,500 = 4,060; / 26.
  assert.equal(federalWithholding(200_000, "biweekly", { status: "single" }), 15_615);
  // Married, semimonthly $3,000, $4,000 of Step 3 credits: 72,000 - 12,900 = 59,100;
  // 2,480 + 12% of 15,000 = 4,280 / 24 = 178.33, less 4,000 / 24 = 166.67.
  assert.equal(federalWithholding(300_000, "semimonthly", { status: "married", dependents: 400_000 }), 1_166);
  // Single with the Step 2 box, monthly $5,000: 60,000 on the checkbox table:
  // 2,900 + 22% of 26,750 = 8,785 / 12.
  assert.equal(federalWithholding(500_000, "monthly", { status: "single", step2: true }), 73_208);
  // Head of household, weekly $1,000, $25 extra: 52,000 - 8,600 = 43,400; 1,770 + 12% of 10,150 = 2,988 / 52 = 57.46.
  assert.equal(federalWithholding(100_000, "weekly", { status: "head", extra: 2_500 }), 5_746 + 2_500);
  // Step 4(a) and 4(b): single monthly $4,000, $6,000 other income, $10,000 deductions:
  // 48,000 + 6,000 - (10,000 + 8,600) = 35,400; 1,240 + 12% of 15,500 = 3,100 / 12.
  assert.equal(federalWithholding(400_000, "monthly", { status: "single", otherIncome: 600_000, deductions: 1_000_000 }), 25_833);
  // Under the allowance: nothing.
  assert.equal(federalWithholding(30_000, "monthly", { status: "single" }), 0);
  assert.equal(federalWithholding(500_000, "monthly", { status: "single", exempt: true }), 0);
});

test("federal withholding, a W-4 from before 2020", () => {
  // Married, 2 allowances, biweekly $2,500: 65,000 - 8,600 = 56,400 on the married standard
  // table: 2,480 + 12% of 12,300 = 3,956 / 26 = 152.15.
  assert.equal(federalWithholding(250_000, "biweekly", { status: "married", allowances: 2 }), 15_215);
});

// EDD, California Withholding Schedules for 2026, Method B, its own examples.
test("California withholding matches EDD's worked examples", () => {
  // Example A: weekly $210, single, one allowance: under the low income exemption.
  assert.equal(californiaWithholding(21_000, "weekly", { status: "single", allowances: 1 }), 0);
  // Example B: biweekly $1,600, married, three allowances, one for estimated deductions: $2.38.
  assert.equal(californiaWithholding(160_000, "biweekly", { status: "married", allowances: 2, estimated: 1 }), 238);
  // Example E: semi-monthly $2,400, married, four allowances: $4.13.
  assert.equal(californiaWithholding(240_000, "semimonthly", { status: "married", allowances: 4 }), 413);
  // Example F: monthly $4,750, married, four allowances: $7.17.
  assert.equal(californiaWithholding(475_000, "monthly", { status: "married", allowances: 4 }), 717);
  // Example D: weekly $950, head of household, three allowances: EDD's per-week figure is
  // $1.69; worked on the year and divided back, as EDD allows, it is within a cent or two.
  const d = californiaWithholding(95_000, "weekly", { status: "head", allowances: 3 });
  assert.ok(Math.abs(d - 169) <= 3, `got ${d}`);
});

const employer = { state: "CA", suiRate: 3.4 };
const dana = {
  id: "e1",
  name: "Dana Brooks",
  payFrequency: "semimonthly",
  w4: { status: "single" },
  de4: { status: "single", allowances: 1 },
};

test("a California paycheck: SDI on all wages, UI and ETT on the first $7,000", () => {
  const line = usPayLine(dana, 350_000, "2026-01-15", 0, employer);
  assert.equal(line.socialSecurity, 21_700);
  assert.equal(line.medicare, 5_075);
  assert.equal(line.stateOther, 4_550, "SDI 1.3%");
  assert.equal(line.futa, 7_350, "CA 2026 FUTA 2.1% (0.6% base + 1.5% credit reduction)");
  assert.equal(line.stateUnemployment, 11_900, "3.4% of 3,500");
  assert.equal(line.stateOtherEmployer, 350, "ETT 0.1%");
  assert.equal(line.net, 350_000 - line.federal - 21_700 - 5_075 - line.stateIncome - 4_550);
  // Explicit employer FUTA override is respected.
  assert.equal(usPayLine(dana, 350_000, "2026-01-15", 0, { ...employer, futaRate: 0.6 }).futa, 2_100);
  // The third paycheck crosses $7,000: only $0 of it is under the limit after two of $3,500.
  const third = usPayLine(dana, 350_000, "2026-02-15", 700_000, employer);
  assert.equal(third.futa, 0);
  assert.equal(third.stateUnemployment, 0);
  assert.equal(third.stateOther, 4_550, "SDI has no limit");
});

test("Texas: no income tax, unemployment on the first $9,000", () => {
  const texan = { ...dana, state: "TX", de4: undefined };
  const line = usPayLine(texan, 500_000, "2026-03-31", 600_000, { state: "TX", suiRate: 2.7 });
  assert.equal(line.stateIncome, 0);
  assert.equal(line.stateOther, 0);
  assert.equal(line.stateUnemployment, 8_100, "2.7% of the $3,000 left under $9,000");
  assert.equal(line.futa, 600, "0.6% of the $1,000 left under $7,000");
});

test("Social Security stops at the wage base; Additional Medicare starts at $200,000", () => {
  const big = { ...dana, w4: { status: "single" } };
  const line = usPayLine(big, 1_000_000, "2026-11-30", 18_000_000, { state: "TX" });
  assert.equal(line.socialSecurity, 27_900, "6.2% of the $4,500 left under $184,500");
  assert.equal(line.medicare, 14_500, "1.45%, nothing over $200,000 yet");
  const over = usPayLine(big, 1_000_000, "2026-12-15", 19_500_000, { state: "TX" });
  assert.equal(over.socialSecurity, 0);
  assert.equal(over.medicare, 14_500 + 4_500, "0.9% on the $5,000 over $200,000");
  assert.equal(over.employerMedicare, 14_500, "no employer share of the extra 0.9%");
});

test("another state's withholding is entered", () => {
  const ny = { ...dana, state: "NY", de4: undefined };
  const line = usPayLine(ny, 300_000, "2026-04-15", 0, { state: "NY", suiRate: 4.1, suiWageBase: 1_330_000 }, { stateIncome: 14_000 });
  assert.equal(line.stateIncome, 14_000);
  assert.deepEqual(line.entered, ["stateIncome"]);
  assert.equal(line.stateUnemployment, 12_300);
});

test("pay runs post as balanced journals and give the W-2 figures", () => {
  const run = (id, payDate, before) => ({
    id,
    payDate,
    periodStart: payDate,
    periodEnd: payDate,
    lines: [usPayLine(dana, 350_000, payDate, before, employer)],
  });
  const runs = [run("r1", "2026-01-15", 0), run("r2", "2026-01-31", 350_000)];
  // Before r2 itself: the earlier run only.
  assert.equal(grossBefore(runs, "e1", "2026-01-31", "r2"), 350_000);
  const accounts = {
    wages: "Wages - 6180", employerTaxes: "Payroll taxes - 6185", netPay: "Wages payable - 2100", federal: "Federal - 2110",
    socialSecurity: "SS - 2120", medicare: "Medicare - 2130", futa: "FUTA - 2140", stateIncome: "CA PIT - 2150",
    stateUnemployment: "CA UI - 2160", otherTaxes: "CA SDI and ETT - 2170",
  };
  const journals = runs.map((r) => payrollRegisterJournal(usPayRunAsPayday(r, () => "Dana Brooks"), accounts, "OsaBooks"));
  for (const j of journals) {
    assert.ok(j);
    assert.equal(j.lines.reduce((s, l) => s + l.amount, 0), 0);
  }
  const [w2] = w2Figures(journals, 2026);
  assert.equal(w2.gross, 700_000);
  assert.equal(w2.socialSecurity, 43_400);
});

test("the next pay period follows the last", () => {
  assert.deepEqual(usNextPeriod({ periodStart: "2026-01-01", periodEnd: "2026-01-15", payDate: "2026-01-15" }, "semimonthly"), {
    periodStart: "2026-01-16", periodEnd: "2026-01-31", payDate: "2026-01-31",
  });
  assert.deepEqual(usNextPeriod({ periodStart: "2026-01-16", periodEnd: "2026-01-31", payDate: "2026-02-05" }, "semimonthly"), {
    periodStart: "2026-02-01", periodEnd: "2026-02-15", payDate: "2026-02-20",
  });
  assert.deepEqual(usNextPeriod({ periodStart: "2026-01-04", periodEnd: "2026-01-17", payDate: "2026-01-23" }, "biweekly"), {
    periodStart: "2026-01-18", periodEnd: "2026-01-31", payDate: "2026-02-06",
  });
  assert.equal(usNextPeriod({ periodStart: "2026-01-01", periodEnd: "2026-01-31", payDate: "2026-01-31" }, "monthly").periodEnd, "2026-02-28");
});

// NYS-50-T-NYS (1/26), Method II: its own examples, pages 16 and 18.
test("New York State withholding matches its worked examples", async () => {
  const { newYorkWithholding } = await import("../dist/index.js");
  assert.equal(newYorkWithholding(40_000, "weekly", { status: "single", allowances: 3 }), 801);
  // Example 2: 165.00 x 0.0753 is 12.4245, which the booklet writes as 12.43 (its other examples round to the nearest cent).
  const single2 = newYorkWithholding(500_000, "semimonthly", { status: "single", allowances: 1 });
  assert.ok(Math.abs(single2 - 25_851) <= 1, `got ${single2}`);
  assert.equal(newYorkWithholding(5_000_000, "monthly", { status: "single", allowances: 3 }), 357_663);
  assert.equal(newYorkWithholding(40_000, "weekly", { status: "married", allowances: 4 }), 669);
  assert.equal(newYorkWithholding(5_000_000, "monthly", { status: "married", allowances: 3 }), 362_209);
  // Example 2, married: the booklet multiplies by 0.070 where its table says 0.0707; a cent apart.
  const two = newYorkWithholding(500_000, "semimonthly", { status: "married", allowances: 3 });
  assert.ok(Math.abs(two - 24_811) <= 1, `got ${two}`);
});

// NYS-50-T-NYC (1/26), Method II: its examples, page 27.
test("New York City withholding matches its worked examples", async () => {
  const { newYorkCityWithholding } = await import("../dist/index.js");
  assert.equal(newYorkCityWithholding(40_000, "weekly", { status: "married", allowances: 4, nyc: true }), 517);
  assert.equal(newYorkCityWithholding(500_000, "semimonthly", { status: "married", allowances: 3, nyc: true }), 18_437);
  assert.equal(newYorkCityWithholding(5_000_000, "monthly", { status: "married", allowances: 3, nyc: true }), 206_873);
  assert.equal(newYorkCityWithholding(40_000, "weekly", { status: "single", allowances: 3, nyc: true }), 611);
  assert.equal(newYorkCityWithholding(40_000, "weekly", { status: "single", allowances: 3 }), 0, "not a city resident");
});

test("a New York paycheck: DBL up to $0.60 a week, Paid Family Leave to its yearly most, city tax", () => {
  const ny = { ...dana, state: "NY", de4: undefined, it2104: { status: "single", allowances: 1, nyc: true } };
  const line = usPayLine(ny, 300_000, "2026-04-15", 0, { state: "NY", suiRate: 4.1 });
  // DBL: 0.5% of 3,000 is 15.00, held to 0.60 x 52/24 weeks = 1.30. PFL: 0.432% = 12.96.
  assert.equal(line.stateOther, 130 + 1_296);
  assert.ok((line.localIncome ?? 0) > 0);
  assert.equal(line.net, 300_000 - line.federal - line.socialSecurity - line.medicare - line.stateIncome - line.stateOther - line.localIncome);
  assert.equal(line.stateUnemployment, 12_300, "4.1% under the $17,600 base");
  // Near the year's PFL most of $411.91: only what is left of it.
  const late = usPayLine(ny, 300_000, "2026-12-15", 9_500_000, { state: "NY", suiRate: 4.1 });
  assert.equal(late.stateOther - 130, 41_191 - Math.round(9_500_000 * 0.00432));
});

test("Florida: no income tax, reemployment tax on the first $7,000", () => {
  const fl = { ...dana, state: "FL", de4: undefined };
  const line = usPayLine(fl, 500_000, "2026-02-27", 500_000, { state: "FL" });
  assert.equal(line.stateIncome, 0);
  assert.equal(line.stateOther, 0);
  assert.equal(line.stateUnemployment, 5_400, "2.7% of the $2,000 left under $7,000");
});

test("New York's Method III for top incomes (page 22)", async () => {
  const { newYorkWithholding } = await import("../dist/index.js");
  // $25,000 a week, single, no allowances: (25,000 - 142.30) x 52 = 1,292,600.40 a year,
  // over $1,077,550: 10.45% of it, / 52 = $2,597.63.
  assert.equal(newYorkWithholding(2_500_000, "weekly", { status: "single", allowances: 0 }), 259_763);
  // Married, the same pay, stays on Method II: under $2,155,350.
  assert.ok(newYorkWithholding(2_500_000, "weekly", { status: "married", allowances: 0 }) < 259_763);
});

test("Pennsylvania: 3.07% flat, 0.07% employee UC on all wages, UC on the first $10,000, local EIT", () => {
  const pa = { ...dana, state: "PA", de4: undefined, localRate: 1.5 };
  const line = usPayLine(pa, 400_000, "2026-05-15", 800_000, { state: "PA" });
  assert.equal(line.stateIncome, 12_280, "3.07% of 4,000");
  assert.equal(line.stateOther, 280, "0.07% of 4,000");
  assert.equal(line.localIncome, 6_000, "the 1.5% earned income tax");
  assert.equal(line.stateUnemployment, 7_644, "3.822% of the $2,000 left under $10,000");
  assert.equal(line.net, 400_000 - line.federal - line.socialSecurity - line.medicare - 12_280 - 280 - 6_000);
});

test("a second run on the same pay date counts the first, so the year's limits hold", () => {
  const pat = { id: "p1", name: "Pat", payFrequency: "monthly", w4: { status: "single" } };
  const tx = { state: "TX" };
  const regular = usPayLine(pat, 600_000, "2026-01-31", grossBefore([], "p1", "2026-01-31"), tx);
  const runs = [{ id: "regular", payDate: "2026-01-31", periodStart: "2026-01-01", periodEnd: "2026-01-31", lines: [regular] }];
  // A bonus run the same day, not saved yet: the regular run is before it.
  assert.equal(grossBefore(runs, "p1", "2026-01-31"), 600_000);
  const bonus = usPayLine(pat, 600_000, "2026-01-31", grossBefore(runs, "p1", "2026-01-31"), tx);
  assert.equal(regular.futa + bonus.futa, 4_200, "FUTA on the first $7,000 only");
  assert.equal(regular.stateUnemployment + bonus.stateUnemployment, 24_300, "Texas SUI on the first $9,000 only");
  // Saved after it, the bonus run counts the regular one, and not the other way round.
  runs.push({ id: "bonus", payDate: "2026-01-31", periodStart: "2026-01-01", periodEnd: "2026-01-31", lines: [bonus] });
  assert.equal(grossBefore(runs, "p1", "2026-01-31", "regular"), 0);
  assert.equal(grossBefore(runs, "p1", "2026-01-31", "bonus"), 600_000);
  // A later date counts both; another employee and another year count nothing.
  assert.equal(grossBefore(runs, "p1", "2026-02-28"), 1_200_000);
  assert.equal(grossBefore(runs, "someone-else", "2026-02-28"), 0);
  assert.equal(grossBefore(runs, "p1", "2027-01-31"), 0);
});

test("whatever the runs and their order, an employee's year never passes a wage base", () => {
  const pat = { id: "p1", name: "Pat", payFrequency: "weekly", w4: { status: "single" } };
  const tx = { state: "TX" };
  // A run a week, with a bonus run on some of the same days, 2026.
  const runs = [];
  let day = new Date(Date.UTC(2026, 0, 2));
  for (let week = 0; week < 52; week += 1) {
    const payDate = day.toISOString().slice(0, 10);
    for (const gross of week % 5 === 0 ? [500_000, 1_500_000] : [500_000]) {
      const line = usPayLine(pat, gross, payDate, grossBefore(runs, "p1", payDate), tx);
      runs.push({ id: `r${runs.length}`, payDate, periodStart: payDate, periodEnd: payDate, lines: [line] });
    }
    day.setUTCDate(day.getUTCDate() + 7);
  }
  const sum = (k) => runs.reduce((s, r) => s + r.lines[0][k], 0);
  const gross = sum("gross");
  assert.ok(gross > 18_450_000 * 2, "enough pay to pass every base");
  assert.equal(sum("futa"), Math.round(700_000 * 0.006), "FUTA: 0.6% of $7,000");
  assert.equal(sum("stateUnemployment"), Math.round(900_000 * 0.027), "Texas SUI: 2.7% of $9,000");
  // Social Security, 6.2% of the 2026 base at most (each line rounds on its own).
  assert.ok(Math.abs(sum("socialSecurity") - Math.round(18_450_000 * 0.062)) <= runs.length, "Social Security stops at the wage base");
  // Additional Medicare: 0.9% of everything over $200,000.
  const extra = sum("medicare") - sum("employerMedicare");
  assert.ok(Math.abs(extra - Math.round((gross - 20_000_000) * 0.009)) <= runs.length, "Additional Medicare from $200,000");
});

test("an employee who has left is on the run covering their last day, and off the ones after", async () => {
  const { onPayRun } = await import("../dist/index.js");
  const left = { id: "p1", name: "Pat", payFrequency: "biweekly", w4: { status: "single" }, ended: "2026-03-10" };
  assert.equal(onPayRun(left, "2026-03-01"), true, "the period with the last day in it: the final paycheck");
  assert.equal(onPayRun(left, "2026-03-10"), true);
  assert.equal(onPayRun(left, "2026-03-11"), false, "a period starting after they left");
  assert.equal(onPayRun({ ...left, ended: undefined }, "2027-01-01"), true, "still employed");
});

test("the employer's own unemployment wage base is its state's, not every state's", async () => {
  const { suiWageBase } = await import("../dist/index.js");
  const employer = { state: "WA", suiWageBase: 7_250_000 };
  assert.equal(suiWageBase("WA", employer), 7_250_000, "the employer's state: its figure");
  assert.equal(suiWageBase("CA", employer), 700_000, "an employee in California: California's $7,000");
  assert.equal(suiWageBase("TX", employer), 900_000);
  assert.equal(suiWageBase("ZZ", { state: "WA" }), undefined, "a state not known here, without a figure");
});

test("every pay run, whatever its people, states and figures, posts a journal that balances", () => {
  // A fixed sequence of "random" numbers, so a failure can be run again.
  let seed = 20261115;
  const next = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const pick = (list) => list[Math.floor(next() * list.length)];
  const accounts = {
    wages: "Wages - 6000", employerTaxes: "Payroll taxes - 6010", netPay: "Wages payable - 2100", federal: "Federal - 2110",
    socialSecurity: "SS - 2120", medicare: "Medicare - 2130", futa: "FUTA - 2140", stateIncome: "State - 2150",
    stateUnemployment: "SUI - 2160", otherTaxes: "Other - 2170", deductions: "Deductions - 2180",
  };
  for (let run = 0; run < 200; run += 1) {
    const employer = { state: pick(["CA", "TX", "FL", "NY", "PA", "WA"]), suiRate: Math.round(next() * 60) / 10 };
    const lines = [];
    for (let e = 0; e < 1 + Math.floor(next() * 5); e += 1) {
      const employee = {
        id: `e${e}`,
        name: `E${e}`,
        payFrequency: pick(["weekly", "biweekly", "semimonthly", "monthly"]),
        w4: { status: pick(["single", "married", "head"]), ...(next() < 0.3 ? { step2: true } : {}), ...(next() < 0.2 ? { extra: 2_500 } : {}) },
        state: pick([undefined, "CA", "NY", "PA", "TX"]),
        ...(next() < 0.3 ? { it2104: { status: "single", allowances: 1, nyc: next() < 0.5 } } : {}),
        ...(next() < 0.2 ? { localRate: 1.5 } : {}),
      };
      const gross = Math.round(next() * 2_000_000) + 1_000;
      const before = Math.round(next() * 25_000_000);
      const entered = next() < 0.2 ? { stateIncome: Math.round(next() * 10_000) } : {};
      lines.push(usPayLine(employee, gross, "2026-06-30", before, employer, entered));
    }
    const day = usPayRunAsPayday({ id: `r${run}`, payDate: "2026-06-30", periodStart: "2026-06-01", periodEnd: "2026-06-30", lines }, (id) => id);
    assert.equal(day.outBy, 0, `run ${run} adds up`);
    const journal = payrollRegisterJournal(day, accounts, "OsaBooks");
    assert.ok(journal !== null, `run ${run} posts`);
    assert.equal(journal.lines.reduce((s, l) => s + l.amount, 0), 0, `run ${run} balances`);
    assert.ok(journal.lines.every((l) => Number.isInteger(l.amount)), `run ${run} in whole cents`);
  }
});

// --- 2027 tables & statutory updates ------------------------------------------

test("usTablesCurrent covers 2026 and 2027 and flags earlier/later years", async () => {
  const { usTablesCurrent, US_PAYROLL_TABLE_YEAR } = await import("../dist/index.js");
  assert.equal(US_PAYROLL_TABLE_YEAR, 2027);
  assert.equal(usTablesCurrent("2025-12-31"), false);
  assert.equal(usTablesCurrent("2026-01-01"), true);
  assert.equal(usTablesCurrent("2026-12-31"), true);
  assert.equal(usTablesCurrent("2027-01-01"), true);
  assert.equal(usTablesCurrent("2027-12-31"), true);
  assert.equal(usTablesCurrent("2028-01-01"), false);
});

// IRS Publication 15-T (2027), Worksheet 1A, page 12 (Rev. Proc. 2026-35).
test("2027 federal withholding matches Publication 15-T (2027) Worksheet 1A", () => {
  // Single, biweekly $2,000: 52,000 - 8,600 = 43,400; 1,280 + 12% of (43,400 - 20,800) = 3,992; / 26 = 153.54.
  assert.equal(federalWithholding(200_000, "biweekly", { status: "single" }, 2027), 15_354);
  // Married, semimonthly $3,000, $4,000 Step 3 credits: 72,000 - 12,900 = 59,100;
  // 2,560 + 12% of (59,100 - 45,900) = 4,144; / 24 = 172.67, less 4,000 / 24 = 166.67 => $6.00.
  assert.equal(federalWithholding(300_000, "semimonthly", { status: "married", dependents: 400_000 }, 2027), 600);
  // Single with Step 2 checkbox, monthly $5,000: 60,000 on 2027 Step 2 table:
  // 2,993.50 + 22% of (60,000 - 34,313) = 8,644.64; / 12 = 720.39.
  assert.equal(federalWithholding(500_000, "monthly", { status: "single", step2: true }, 2027), 72_039);
  // Married with Step 2 checkbox, monthly $6,000: 72,000 on 2027 Step 2 MFJ table:
  // 5,987 + 22% of (72,000 - 68,625) = 6,729.50; / 12 = 560.79.
  assert.equal(federalWithholding(600_000, "monthly", { status: "married", step2: true }, 2027), 56_079);
  // Head of household, weekly $1,000, $25 extra: 52,000 - 8,600 = 43,400;
  // 1,825 + 12% of (43,400 - 34,575) = 2,884; / 52 = 55.46 + 25.00 = 80.46.
  assert.equal(federalWithholding(100_000, "weekly", { status: "head", extra: 2_500 }, 2027), 5_546 + 2_500);
  // Head of household with Step 2 checkbox, biweekly $2,000: 52,000 on 2027 Step 2 HOH table:
  // 3,996.50 + 22% of (52,000 - 47,288) = 5,033.14; / 26 = 193.58.
  assert.equal(federalWithholding(200_000, "biweekly", { status: "head", step2: true }, 2027), 19_358);
  // Pre-2020 W-4, married, 2 allowances, biweekly $2,500: 65,000 - 8,600 = 56,400 on 2027 MFJ standard:
  // 2,560 + 12% of (56,400 - 45,900) = 3,820; / 26 = 146.92.
  assert.equal(federalWithholding(250_000, "biweekly", { status: "married", allowances: 2 }, 2027), 14_692);
});

// EDD, California Withholding Schedules for 2027, Method B (27methb.pdf, pages 2-4).
test("2027 California withholding matches EDD 2027 Method B worked examples & 1.4% SDI", () => {
  // Example A: weekly $210, single, 1 allowance -> $0 (under $19,528 low-income exemption).
  assert.equal(californiaWithholding(21_000, "weekly", { status: "single", allowances: 1 }, 2027), 0);
  // Example E (annualized exact): semimonthly $2,400, married, 4 allowances -> $2.52 exact.
  assert.equal(californiaWithholding(240_000, "semimonthly", { status: "married", allowances: 4 }, 2027), 252);
  // Example F (annualized exact): monthly $4,750, married, 4 allowances -> $3.93 exact.
  assert.equal(californiaWithholding(475_000, "monthly", { status: "married", allowances: 4 }, 2027), 393);
  // Example B (biweekly $1,600, married, 2 regular + 1 estimated): per-period is $1.33; annualized within a few cents.
  const b = californiaWithholding(160_000, "biweekly", { status: "married", allowances: 2, estimated: 1 }, 2027);
  assert.ok(Math.abs(b - 133) <= 3, `got ${b}`);
  // Example C (monthly $5,500, married, 5 allowances): per-period is $5.97; annualized within a few cents.
  const c = californiaWithholding(550_000, "monthly", { status: "married", allowances: 5 }, 2027);
  assert.ok(Math.abs(c - 597) <= 3, `got ${c}`);
  // Example D (weekly $950, head of household, 3 allowances): per-period is $1.02; annualized within a few cents.
  const d = californiaWithholding(95_000, "weekly", { status: "head", allowances: 3 }, 2027);
  assert.ok(Math.abs(d - 102) <= 3, `got ${d}`);
  // 2027 CA paycheck: SDI 1.4% (no cap), 2027 federal & CA withholding, 2027 FUTA 0.6% (credit reduction not finalized until Nov 2027).
  const line = usPayLine(dana, 350_000, "2027-01-15", 0, employer);
  assert.equal(line.stateOther, 4_900, "2027 CA SDI 1.4%");
  assert.equal(line.futa, 2_100, "2027 CA FUTA defaults to 0.6% before Nov 2027 DOL determination");
  assert.equal(line.federal, federalWithholding(350_000, "semimonthly", dana.w4, 2027));
  assert.equal(line.stateIncome, californiaWithholding(350_000, "semimonthly", dana.de4, 2027));
});

test("2027 Social Security wage base is $192,300", async () => {
  const { socialSecurityWageBase } = await import("../dist/index.js");
  assert.equal(socialSecurityWageBase(2026), 18_450_000);
  assert.equal(socialSecurityWageBase(2027), 19_230_000);
  const big = { ...dana, state: "TX", de4: undefined, w4: { status: "single" } };
  // $190,000 YTD + $10,000 gross in 2027: $2,300 remaining under $192,300 -> 6.2% = $142.60.
  const line = usPayLine(big, 1_000_000, "2027-11-30", 19_000_000, { state: "TX" });
  assert.equal(line.socialSecurity, 14_260, "6.2% of the $2,300 left under $192,300");
  // Same wages in 2026 would have $0 SS (already over $184,500).
  assert.equal(usPayLine(big, 1_000_000, "2026-11-30", 19_000_000, { state: "TX" }).socialSecurity, 0);
});

// NYS-50-T-NYS (1/27), Method II worked examples (Single & Married), plus 2027 UI $18,600 & PFL 0.452% / $451.81.
test("2027 New York State withholding, UI wage base ($18,600), and PFL (0.452% / $451.81)", async () => {
  const { newYorkWithholding, suiWageBase } = await import("../dist/index.js");
  // Official NYS-50-T-NYS (1/27) Single examples 1-3:
  assert.equal(newYorkWithholding(40_000, "weekly", { status: "single", allowances: 3 }, 2027), 780);
  assert.equal(newYorkWithholding(500_000, "semimonthly", { status: "single", allowances: 1 }, 2027), 25_391);
  assert.equal(newYorkWithholding(5_000_000, "monthly", { status: "single", allowances: 3 }, 2027), 357_663);
  // Official NYS-50-T-NYS (1/27) Married examples 1-3:
  assert.equal(newYorkWithholding(40_000, "weekly", { status: "married", allowances: 4 }, 2027), 652);
  assert.equal(newYorkWithholding(500_000, "semimonthly", { status: "married", allowances: 3 }, 2027), 24_360);
  assert.equal(newYorkWithholding(5_000_000, "monthly", { status: "married", allowances: 3 }, 2027), 362_201);
  // UI wage base by year:
  assert.equal(suiWageBase("NY", { state: "NY" }, 2026), 1_760_000);
  assert.equal(suiWageBase("NY", { state: "NY" }, 2027), 1_860_000);
  // 2027 NY paycheck: PFL 0.452% + DBL $1.30 (semimonthly), UI on remaining wages up to $18,600.
  const ny = { ...dana, state: "NY", de4: undefined, it2104: { status: "single", allowances: 1, nyc: true } };
  const line = usPayLine(ny, 300_000, "2027-04-15", 1_700_000, { state: "NY", suiRate: 4.1 });
  assert.equal(line.stateOther, 130 + 1_356, "DBL $1.30 + 2027 PFL 0.452% of $3,000");
  assert.equal(line.stateUnemployment, 6_560, "4.1% of the $1,600 left under NY's $18,600 2027 UI base");
  // Near 2027 PFL cap ($451.81): only remainder withheld.
  const late = usPayLine(ny, 300_000, "2027-12-15", 9_900_000, { state: "NY", suiRate: 4.1 });
  assert.equal(late.stateOther - 130, 45_181 - Math.round(9_900_000 * 0.00452));
});
