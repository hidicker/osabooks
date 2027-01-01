import assert from "node:assert/strict";
import test from "node:test";
import { leaveBalance, leavePays, ordinaryHourlyRate, ordinaryWeeklyPayOf, terminationLeavePayout } from "../dist/index.js";

// Someone on $52,000 a year, paid fortnightly from 1 April 2024: $2,000 a
// fortnight, $1,000 a week.
const pays = [];
for (let d = new Date(Date.UTC(2024, 3, 12)); d <= new Date(Date.UTC(2026, 2, 31)); d.setUTCDate(d.getUTCDate() + 14)) {
  pays.push({ date: d.toISOString().slice(0, 10), gross: 200000 });
}
const base = {
  employeeId: "e1",
  startDate: "2024-04-01",
  pays,
  taken: [],
  ordinaryWeeklyPay: ordinaryWeeklyPayOf({ annualSalary: 5200000, payFrequency: "fortnightly" }),
};

test("four weeks of annual holidays at each anniversary, less what was taken", () => {
  const b = leaveBalance({
    ...base,
    asAt: "2026-03-31",
    taken: [{ employeeId: "e1", kind: "annual", from: "2025-12-22", days: 10 }],
  });
  // One anniversary (1 April 2025) by 31 March 2026: 4 weeks, 2 taken.
  assert.equal(b.annualEntitledWeeks, 4);
  assert.equal(b.annualTakenWeeks, 2);
  assert.equal(b.annualWeeks, 2);
  assert.equal(b.lastAnniversary, "2025-04-01");
  assert.equal(b.nextAnniversary, "2026-04-01");
});

test("holiday pay owing: weeks owed at the greater weekly rate, plus 8% since the anniversary", () => {
  const b = leaveBalance({ ...base, asAt: "2026-03-31" });
  assert.equal(b.ordinaryWeeklyPay, 100000);
  assert.ok(b.averageWeeklyEarnings >= 100000);
  // 4 weeks at the weekly rate, plus 8% of the year's gross since 1 April 2025.
  assert.equal(b.owing, Math.round(4 * b.weeklyRate) + Math.round(b.grossSinceAnniversary * 0.08));
  assert.equal(b.accruedSinceAnniversary, Math.round(b.grossSinceAnniversary * 0.08));
});

test("sick leave: 10 days at six months, 10 more each year, the balance held to 20", () => {
  // 1 Oct 2024 and 1 Oct 2025: 10 + 10, none taken -> 20.
  assert.equal(leaveBalance({ ...base, asAt: "2026-03-31" }).sickDays, 20);
  // Before six months: none yet.
  const early = leaveBalance({ ...base, asAt: "2024-09-01" });
  assert.equal(early.sickDays, 0);
  assert.equal(early.nextSickEntitlement, "2024-10-01");
  // Three days taken in between: 10 - 3 + 10 = 17.
  const used = leaveBalance({
    ...base,
    asAt: "2026-03-31",
    taken: [{ employeeId: "e1", kind: "sick", from: "2025-02-10", days: 3 }],
  });
  assert.equal(used.sickDays, 17);
  // A third year would take 20 past 20: it stays at 20.
  assert.equal(leaveBalance({ ...base, asAt: "2027-01-01" }).sickDays, 20);
});

test("pay as you go: no annual balance and nothing owing", () => {
  const b = leaveBalance({ ...base, asAt: "2026-03-31", settings: { employeeId: "e1", payAsYouGo: true } });
  assert.equal(b.annualWeeks, 0);
  assert.equal(b.owing, 0);
});

test("an opening balance counts, and only later anniversaries add to it", () => {
  const b = leaveBalance({
    ...base,
    asAt: "2026-03-31",
    settings: { employeeId: "e1", opening: { asAt: "2025-06-30", annualWeeks: 3.5, sickDays: 8 } },
  });
  assert.equal(b.annualEntitledWeeks, 3.5);
  // The 1 Oct 2025 sick entitlement adds 10 to the 8 held.
  assert.equal(b.sickDays, 18);
});

test("a leave request counts working days: 3 to 8 October 2026", async () => {
  const { workingDaysBetween, regionalAnniversary } = await import("../dist/index.js");
  // Saturday 3 to Thursday 8 October: Monday to Thursday, 4 days -- 32 hours at 8 a day.
  assert.equal(workingDaysBetween("2026-10-03", "2026-10-08"), 4);
  // Regional anniversary days, as MBIE lists them observed in 2026.
  assert.equal(regionalAnniversary("Wellington", 2026), "2026-01-19");
  assert.equal(regionalAnniversary("Auckland", 2026), "2026-01-26");
  assert.equal(regionalAnniversary("Canterbury", 2026), "2026-11-13");
  // Canterbury Show Day is not a working day there.
  assert.equal(workingDaysBetween("2026-11-09", "2026-11-13", "Canterbury"), 4);
  assert.equal(workingDaysBetween("2026-11-09", "2026-11-13"), 5);
});

test("family violence leave is 10 days a year, and alternative holidays are earned and taken", () => {
  const b = leaveBalance({
    ...base,
    asAt: "2026-03-31",
    settings: { employeeId: "e1", hoursPerWeek: 40 },
    taken: [
      { employeeId: "e1", kind: "family-violence", from: "2025-11-03", days: 2 },
      { employeeId: "e1", kind: "family-violence", from: "2025-05-03", days: 4 },
      { employeeId: "e1", kind: "alternative-earned", from: "2025-12-25", days: 1 },
    ],
  });
  // Only what was taken since the 1 October 2025 entitlement counts against this year's 10.
  assert.equal(b.familyViolenceDays, 8);
  assert.equal(b.alternativeDays, 1);
  assert.equal(b.hoursPerDay, 8);
});

test("regional anniversary days match Xero's 2026 holiday list", async () => {
  const { regionalAnniversary } = await import("../dist/index.js");
  assert.equal(regionalAnniversary("Wellington", 2026), "2026-01-19");
  assert.equal(regionalAnniversary("Auckland", 2026), "2026-01-26");
  assert.equal(regionalAnniversary("Nelson", 2026), "2026-02-02");
  assert.equal(regionalAnniversary("Taranaki", 2026), "2026-03-09");
  assert.equal(regionalAnniversary("Otago", 2026), "2026-03-23");
});

test("Holidays Act s 8(2) & s 14: 4-week average OWP for variable hours and pro-rata AWE for < 12 months", () => {
  // Employee started 10 weeks ago (70 days) earning $1,200/wk for 6 weeks then $1,600/wk for last 4 weeks.
  const recentPays = [
    { date: "2026-01-25", gross: 120000 },
    { date: "2026-02-01", gross: 120000 },
    { date: "2026-02-08", gross: 120000 },
    { date: "2026-02-15", gross: 120000 },
    { date: "2026-02-22", gross: 120000 },
    { date: "2026-03-01", gross: 120000 },
    { date: "2026-03-08", gross: 160000 },
    { date: "2026-03-15", gross: 160000 },
    { date: "2026-03-22", gross: 160000 },
    { date: "2026-03-29", gross: 160000 },
  ];
  const b = leaveBalance({
    employeeId: "e2",
    startDate: "2026-01-20", // 70 days = 10 weeks before 2026-03-31
    asAt: "2026-03-31",
    pays: recentPays,
    taken: [],
    ordinaryWeeklyPay: 0, // variable/irregular hours -> 4-week OWP applies
    settings: { employeeId: "e2", variableHours: true },
  });
  // Last 4 weeks: 4 x $1,600 = $6,400 / 4 = $1,600 OWP.
  assert.equal(b.ordinaryWeeklyPay, 160000);
  // Total 10 weeks: $13,600 / 10 weeks = $1,360 pro-rata AWE (not $13,600 / 52 = $261.54!).
  assert.equal(b.averageWeeklyEarnings, 136000);
  assert.equal(b.weeklyRate, 160000);
});

// $52,000 a year, $1,000 a week, paid weekly for 25 weeks since 1 April 2026.
const weeklyRuns = Array.from({ length: 25 }, (_, i) => {
  const at = (days) => new Date(Date.UTC(2026, 3, 1 + i * 7 + days)).toISOString().slice(0, 10);
  return { periodStart: at(0), periodEnd: at(6), payDate: at(6), lines: [{ employeeId: "e1", gross: 100000 }] };
});
const inAdvance = (taken, over = {}) =>
  leaveBalance({
    employeeId: "e1",
    startDate: "2026-04-01",
    asAt: "2026-09-22",
    pays: leavePays(weeklyRuns, "e1"),
    taken,
    ordinaryWeeklyPay: 100000,
    ...over,
  });

test("leave taken in advance comes off the 8% owed on leaving (ss 23 and 25)", () => {
  // 25,000 earned, 8% is 2,000; two weeks paid in advance at 1,000 each.
  const b = inAdvance([{ employeeId: "e1", kind: "annual", from: "2026-07-01", days: 10 }]);
  assert.equal(b.accruedSinceAnniversary, 200000);
  assert.equal(b.advanceWeeks, 2);
  assert.equal(b.advancePaid, 200000);
  assert.equal(b.advanceEstimated, false);
  assert.equal(b.owing, 0);
  const p = terminationLeavePayout(b);
  assert.deepEqual([p.gross, p.accrued8PercentPay, p.advanceDeducted, p.overpaidInAdvance], [0, 200000, 200000, 0]);
});

test("leave in advance is taken off at what was paid, not today's rate, and no more than is owed", () => {
  const one = inAdvance([{ employeeId: "e1", kind: "annual", from: "2026-07-01", days: 5, paid: 90000 }]);
  assert.equal(one.advancePaid, 90000);
  assert.equal(one.owing, 110000);
  const three = terminationLeavePayout(inAdvance([{ employeeId: "e1", kind: "annual", from: "2026-07-01", days: 15 }]));
  // 3,000 paid against 2,000 owed: the 1,000 is said, and not taken from pay.
  assert.deepEqual([three.gross, three.overpaidInAdvance], [0, 100000]);
});

test("an anniversary makes up leave in advance; only the latest days are still in advance", () => {
  const b = leaveBalance({
    ...base,
    asAt: "2026-03-31",
    taken: [
      { employeeId: "e1", kind: "annual", from: "2024-12-20", days: 10, paid: 1 },
      { employeeId: "e1", kind: "annual", from: "2025-12-22", days: 15, paid: 330000 },
    ],
  });
  // 4 weeks owed, 5 taken: one week of the last three.
  assert.equal(b.advanceWeeks, 1);
  assert.equal(b.advancePaid, 110000);
});

test("four-week average pay goes by the days each pay covers (s 8(2))", () => {
  const month = (start, end, payDate, gross = 433333, extraPay) => ({
    periodStart: start, periodEnd: end, payDate, lines: [{ employeeId: "e1", gross: gross + (extraPay ?? 0), extraPay }],
  });
  const runs = [
    month("2026-04-01", "2026-04-30", "2026-04-30"),
    month("2026-05-01", "2026-05-31", "2026-05-31", 433333, 500000),
    month("2026-06-01", "2026-06-30", "2026-06-30"),
  ];
  const owp = (asAt) =>
    leaveBalance({
      employeeId: "e1", startDate: "2026-04-01", asAt, pays: leavePays(runs, "e1", asAt), taken: [],
      settings: { employeeId: "e1", variableHours: true }, ordinaryWeeklyPay: 0,
    }).ordinaryWeeklyPay;
  // A month is longer than four weeks: that month's pay over the weeks in it.
  assert.equal(owp("2026-06-30"), Math.round(433333 / (30 / 7)));
  // Just before the next payday no pay fell in the last 28 days: the same.
  assert.equal(owp("2026-07-29"), Math.round(433333 / (30 / 7)));
  // The one-off bonus is not ordinary pay.
  assert.equal(owp("2026-05-31"), Math.round(433333 / (31 / 7)));
  // Weekly pays: the last four of them.
  const b = inAdvance([], { ordinaryWeeklyPay: 0, asAt: "2026-09-25" });
  assert.equal(b.ordinaryWeeklyPay, 100000);
});

test("an hour of a salary is worked from the hours usually worked, never an assumed 40", () => {
  assert.equal(ordinaryHourlyRate({ annualSalary: 3120000, weeklyHours: 20 }), 3000);
  assert.equal(ordinaryHourlyRate({ annualSalary: 3120000 }), null);
  assert.equal(ordinaryHourlyRate({ hourlyRate: 3000 }), 3000);
});
