import type { IsoDate } from "./dates.js";
import type { Cents } from "./money.js";

/**
 * Leave under the Holidays Act 2003: what each employee is owed, and what it
 * is worth.
 *
 * The parts a bookkeeper keeps, as the Act sets them:
 *
 *  * **Annual holidays**: four weeks at each anniversary of starting, held in
 *    weeks because the Act counts them in weeks. Before an anniversary they
 *    are not yet an entitlement, but 8% of the gross earned since the last one
 *    is owed if the job ends -- which is why it is a liability at balance date.
 *    Paid at the greater of ordinary weekly pay and average weekly earnings
 *    over the last 12 months.
 *  * **Sick leave**: 10 days once six months of current continuous employment
 *    is reached, and 10 more each 12 months after; unused days carry over, but
 *    a balance is not topped up beyond 20.
 *  * **Pay as you go**: for someone whose agreement adds 8% to each pay --
 *    casual, or fixed-term under 12 months -- there is no annual balance to
 *    keep, and nothing is owed at balance date.
 *
 * What this does not decide: whether a particular payment counts as gross
 * earnings, what a week means for somebody with no regular pattern, and the
 * relevant daily pay for sick and public holidays. Those are judgements the
 * Act leaves unclear, and the figures here say what they assumed.
 */

export type LeaveKind =
  | "annual"
  | "sick"
  | "family-violence"
  | "bereavement"
  | "alternative"
  | "alternative-earned"
  | "annual-cashup"
  | "parental"
  | "other";

export interface LeaveTaken {
  employeeId: string;
  kind: LeaveKind;
  /** First day away. */
  from: IsoDate;
  /** Last day away, where the leave runs over several days. */
  to?: IsoDate;
  /** Working days taken: annual leave is turned into weeks by the days the employee works a week. */
  days: number;
  /**
   * Gross paid for this leave. Needed only where the leave was taken before it
   * was an entitlement: what was paid comes off the 8% owed on leaving
   * (Holidays Act ss 23 and 25). Absent, it is read from the pay run the leave
   * fell in.
   */
  paid?: Cents;
  note?: string;
}

/** One pay, as leave reads it. */
export interface LeavePay {
  /** The payday. */
  date: IsoDate;
  gross: Cents;
  /** The days the pay covers, from its pay run. */
  periodStart?: IsoDate;
  periodEnd?: IsoDate;
  /** What of `gross` is a one-off lump sum: in gross earnings, but not ordinary weekly pay (s 8(2)). */
  oneOff?: Cents;
}

/**
 * An employee's pays from the pay runs, for `leaveBalance`. Withholding income
 * -- directors' fees and the like -- is not earnings for holiday pay.
 */
export function leavePays(
  payRuns: readonly {
    payDate: IsoDate;
    periodStart?: IsoDate | undefined;
    periodEnd?: IsoDate | undefined;
    lines: readonly { employeeId: string; gross: Cents; extraPay?: Cents | undefined; withholding?: boolean | undefined }[];
  }[],
  employeeId: string,
  until?: IsoDate,
): LeavePay[] {
  const pays: LeavePay[] = [];
  for (const run of payRuns) {
    if (until !== undefined && run.payDate > until) continue;
    for (const line of run.lines) {
      if (line.employeeId !== employeeId || line.withholding === true) continue;
      pays.push({
        date: run.payDate,
        gross: line.gross,
        ...(run.periodStart !== undefined && run.periodEnd !== undefined && run.periodEnd >= run.periodStart
          ? { periodStart: run.periodStart, periodEnd: run.periodEnd }
          : {}),
        ...(line.extraPay ? { oneOff: line.extraPay } : {}),
      });
    }
  }
  return pays;
}

export interface LeaveSettings {
  employeeId: string;
  /** Days worked in a usual week, to turn days of annual leave into weeks. Default 5. */
  daysPerWeek?: number;
  /** Hours worked in a usual week, for leave in hours as payroll keeps it. Default 40. */
  hoursPerWeek?: number;
  /** The region whose anniversary day is a public holiday for this employee (Xero's holiday group). */
  region?: string;
  /** 8% added to every pay instead of annual holidays (casual, or fixed-term under a year). */
  payAsYouGo?: boolean;
  /** Variable/irregular weekly hours: apply Holidays Act s 8(2) 4-week average OWP. */
  variableHours?: boolean;
  /** Balances carried in from before these records, as at a date. */
  opening?: { asAt: IsoDate; annualWeeks: number; sickDays: number };
}

export interface LeaveBalance {
  employeeId: string;
  asAt: IsoDate;
  payAsYouGo: boolean;
  /** Weeks of annual holidays owed and not yet taken. */
  annualWeeks: number;
  annualEntitledWeeks: number;
  annualTakenWeeks: number;
  /** The last anniversary on or before the date, or the start date if none yet. */
  lastAnniversary: IsoDate | null;
  nextAnniversary: IsoDate | null;
  /** Gross earned since the last anniversary, and the 8% of it owed if employment ended. */
  grossSinceAnniversary: Cents;
  accruedSinceAnniversary: Cents;
  sickDays: number;
  /** When the next 10 days of sick leave arrive. */
  nextSickEntitlement: IsoDate | null;
  /** Family violence leave left this year: 10 days from each entitlement date, not carried over. */
  familyViolenceDays: number;
  /** Alternative holidays (days in lieu) earned and not yet taken. */
  alternativeDays: number;
  /** Hours a usual week and day, for showing balances in hours. */
  hoursPerWeek: number;
  hoursPerDay: number;
  /** Ordinary weekly pay, as the employment agreement sets it. */
  ordinaryWeeklyPay: Cents;
  /** Gross earnings over the 12 months to the date, divided by 52. */
  averageWeeklyEarnings: Cents;
  /** The weekly rate annual holidays are paid at: the greater of the two. */
  weeklyRate: Cents;
  /** Weeks taken before they were an entitlement, and not yet made up by an anniversary. */
  advanceWeeks: number;
  /** Gross paid for those weeks, which comes off the 8% (ss 23 and 25). */
  advancePaid: Cents;
  /** Some of `advancePaid` is worked out at the weekly rate: no amount or pay run to read it from. */
  advanceEstimated: boolean;
  /** Holiday pay owing at the date: weeks owed at the weekly rate, plus the 8% accrued less leave paid in advance. */
  owing: Cents;
  notes: string[];
}

function addMonths(date: IsoDate, months: number): IsoDate {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10) as IsoDate;
}

const dayNumber = (date: IsoDate): number => Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
const dayOf = (n: number): IsoDate => new Date(n * 86_400_000).toISOString().slice(0, 10) as IsoDate;

/**
 * Ordinary weekly pay by the Act's formula for somebody with no regular week
 * (s 8(2)): gross earnings over the 4 weeks to the end of the last pay period,
 * less one-off payments, divided by 4; or, where a pay period is longer than 4
 * weeks, that one period's over the weeks in it. By the days each pay covers,
 * never the day it was paid: a month's pay is not four weeks', and whether one
 * payday or none fell in the last 28 days says nothing about the pay.
 */
function averageWeeklyPay(pays: readonly LeavePay[], asAt: IsoDate): Cents {
  const ordinary = (p: LeavePay): number => p.gross - (p.oneOff ?? 0);
  const made = pays.filter((p) => p.date <= asAt);
  const dated = made.filter((p): p is LeavePay & { periodStart: IsoDate; periodEnd: IsoDate } => p.periodStart !== undefined && p.periodEnd !== undefined);
  if (dated.length < made.length || dated.length === 0) {
    // Pays with no period to go by: the paydays in the last 28 days.
    const from = dayOf(dayNumber(asAt) - 28);
    return Math.round(made.filter((p) => p.date > from).reduce((s, p) => s + ordinary(p), 0) / 4) as Cents;
  }
  const ended = dated.filter((p) => p.periodEnd <= asAt);
  const last = [...(ended.length > 0 ? ended : dated)].sort(
    (a, b) => b.periodEnd.localeCompare(a.periodEnd) || a.periodStart.localeCompare(b.periodStart),
  )[0]!;
  const end = dayNumber(last.periodEnd);
  const length = end - dayNumber(last.periodStart) + 1;
  const start = length > 28 ? dayNumber(last.periodStart) : end - 27;
  const earned = dated.reduce((s, p) => {
    const a = dayNumber(p.periodStart);
    const b = dayNumber(p.periodEnd);
    const shared = Math.min(b, end) - Math.max(a, start) + 1;
    return shared > 0 ? s + (ordinary(p) * shared) / (b - a + 1) : s;
  }, 0);
  return Math.round(earned / ((end - start + 1) / 7)) as Cents;
}

export function leaveBalance(options: {
  employeeId: string;
  startDate: IsoDate;
  asAt: IsoDate;
  settings?: LeaveSettings;
  /** This employee's pays: see `leavePays`. */
  pays: readonly LeavePay[];
  taken: readonly LeaveTaken[];
  /** Ordinary weekly pay, from the salary or the hourly rate and usual hours. */
  ordinaryWeeklyPay: Cents;
}): LeaveBalance {
  const { employeeId, startDate, asAt } = options;
  const settings = options.settings;
  const daysPerWeek = settings?.daysPerWeek && settings.daysPerWeek > 0 ? settings.daysPerWeek : 5;
  const payAsYouGo = settings?.payAsYouGo === true;
  const opening = settings?.opening;
  const notes: string[] = [];
  const mine = options.taken.filter((t) => t.employeeId === employeeId && t.from <= asAt);

  // --- annual holidays ---
  // Entitlements arise at each anniversary; with an opening balance, only the
  // anniversaries after its date add to it.
  let annualEntitled = opening?.annualWeeks ?? 0;
  let lastAnniversary: IsoDate | null = null;
  let nextAnniversary: IsoDate | null = null;
  for (let years = 1; years < 100; years++) {
    const anniversary = addMonths(startDate, years * 12);
    if (anniversary > asAt) {
      nextAnniversary = anniversary;
      break;
    }
    lastAnniversary = anniversary;
    if (!payAsYouGo && (opening === undefined || anniversary > opening.asAt)) annualEntitled += 4;
  }
  const since = lastAnniversary ?? startDate;
  // Leave taken and leave cashed up both come off the annual balance.
  const annualLeave = mine.filter(
    (t) => (t.kind === "annual" || t.kind === "annual-cashup") && (opening === undefined || t.from > opening.asAt),
  );
  const annualTakenDays = annualLeave.reduce((s, t) => s + t.days, 0);
  const annualTaken = annualTakenDays / daysPerWeek;
  const annualWeeks = payAsYouGo ? 0 : annualEntitled - annualTaken;
  if (annualWeeks < 0) notes.push("More annual leave has been taken than is owed: leave in advance, by agreement.");

  const grossSinceAnniversary = options.pays
    .filter((p) => p.date >= since && p.date <= asAt)
    .reduce((s, p) => s + p.gross, 0);
  const accruedSinceAnniversary = payAsYouGo ? 0 : Math.round(grossSinceAnniversary * 0.08);

  // --- sick leave ---
  let sickDays = opening?.sickDays ?? 0;
  let nextSickEntitlement: IsoDate | null = null;
  const sickTakenAll = mine.filter((t) => t.kind === "sick");
  // Walk the entitlement dates in order, taking off sick days used before each.
  const sickDates: IsoDate[] = [];
  for (let n = 0; n < 100; n++) {
    const date = addMonths(startDate, 6 + n * 12);
    if (date > asAt) {
      nextSickEntitlement = date;
      break;
    }
    if (opening === undefined || date > opening.asAt) sickDates.push(date);
  }
  let cursor: IsoDate = opening?.asAt ?? startDate;
  const takenBetween = (from: IsoDate, to: IsoDate): number =>
    sickTakenAll.filter((t) => t.from > from && t.from <= to).reduce((s, t) => s + t.days, 0);
  for (const date of sickDates) {
    sickDays -= takenBetween(cursor, date);
    // A new 10 days, but a balance is not topped up past 20.
    sickDays = Math.max(sickDays, Math.min(sickDays + 10, 20));
    cursor = date;
  }
  sickDays -= takenBetween(cursor, asAt);

  // Family violence leave: the same eligibility as sick leave, 10 days a
  // year, and none of it carried over.
  const lastSickDate = sickDates[sickDates.length - 1] ?? (addMonths(startDate, 6) <= asAt ? addMonths(startDate, 6) : null);
  const familyViolenceDays =
    lastSickDate === null
      ? 0
      : 10 - mine.filter((t) => t.kind === "family-violence" && t.from >= lastSickDate).reduce((s, t) => s + t.days, 0);

  // Alternative holidays: a day earned for each public holiday worked that
  // would otherwise have been a working day, kept until taken.
  const alternativeDays =
    mine.filter((t) => t.kind === "alternative-earned").reduce((s, t) => s + t.days, 0) -
    mine.filter((t) => t.kind === "alternative").reduce((s, t) => s + t.days, 0);
  const hoursPerWeek = settings?.hoursPerWeek && settings.hoursPerWeek > 0 ? settings.hoursPerWeek : 40;

  // --- what it is worth ---
  const yearAgo = addMonths(asAt, -12);
  const lastYear = options.pays.filter((p) => p.date > yearAgo && p.date <= asAt).reduce((s, p) => s + p.gross, 0);
  // Holidays Act s 14: divide by 52 for >= 12 months service, or actual weeks
  // employed (min 1) for employees with < 12 months service.
  const daysEmployed = Math.max(
    1,
    Math.round((Date.parse(`${asAt}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000),
  );
  const weeksForAwe = startDate > yearAgo ? Math.min(52, Math.max(1, daysEmployed / 7)) : 52;
  const averageWeeklyEarnings = Math.round(lastYear / weeksForAwe);

  // Holidays Act s 8(2): the average, for variable hours or whenever no fixed
  // salary or standard hours set the week's pay.
  const fourWeekOwp = averageWeeklyPay(options.pays, asAt);
  const ordinaryWeeklyPay =
    options.ordinaryWeeklyPay <= 0 || settings?.variableHours === true
      ? (Math.max(options.ordinaryWeeklyPay, fourWeekOwp) as Cents)
      : options.ordinaryWeeklyPay;
  const weeklyRate = Math.max(ordinaryWeeklyPay, averageWeeklyEarnings);
  if (startDate > yearAgo) {
    notes.push("Employed less than 12 months: average weekly earnings pro-rated over actual weeks employed.");
  }

  // Leave in advance: the latest days taken are the ones not yet earned, so
  // what was paid for them is read back from the last leave first.
  const advanceWeeks = payAsYouGo ? 0 : Math.max(0, -annualWeeks);
  let advancePaid = 0;
  let advanceEstimated = false;
  let left = advanceWeeks * daysPerWeek;
  for (const t of [...annualLeave].sort((a, b) => b.from.localeCompare(a.from))) {
    if (left <= 1e-9) break;
    const days = Math.min(left, t.days);
    left -= days;
    if (t.paid !== undefined) {
      advancePaid += (t.paid * days) / t.days;
      continue;
    }
    // The pay run it fell in: a week's pay at that time.
    const run = options.pays.find(
      (p) => p.periodStart !== undefined && p.periodEnd !== undefined && p.periodStart <= t.from && p.periodEnd >= t.from && p.gross > (p.oneOff ?? 0),
    );
    if (run !== undefined) {
      const weeks = (dayNumber(run.periodEnd as IsoDate) - dayNumber(run.periodStart as IsoDate) + 1) / 7;
      advancePaid += ((run.gross - (run.oneOff ?? 0)) / weeks) * (days / daysPerWeek);
    } else {
      advancePaid += weeklyRate * (days / daysPerWeek);
      advanceEstimated = true;
    }
  }
  if (left > 1e-9) {
    // In advance at the opening balance: nothing here says what was paid.
    advancePaid += weeklyRate * (left / daysPerWeek);
    advanceEstimated = true;
  }
  advancePaid = Math.round(advancePaid);
  if (advanceEstimated && advancePaid > 0) {
    notes.push("What was paid for leave in advance is worked out at today's weekly rate: enter the amount paid against the leave.");
  }
  const owing = payAsYouGo
    ? 0
    : Math.round(Math.max(annualWeeks, 0) * weeklyRate) + Math.max(0, accruedSinceAnniversary - advancePaid);

  return {
    employeeId,
    asAt,
    payAsYouGo,
    annualWeeks,
    annualEntitledWeeks: annualEntitled,
    annualTakenWeeks: annualTaken,
    lastAnniversary,
    nextAnniversary,
    grossSinceAnniversary: grossSinceAnniversary as Cents,
    accruedSinceAnniversary: accruedSinceAnniversary as Cents,
    sickDays,
    nextSickEntitlement,
    familyViolenceDays,
    alternativeDays,
    hoursPerWeek,
    hoursPerDay: hoursPerWeek / daysPerWeek,
    ordinaryWeeklyPay,
    averageWeeklyEarnings: averageWeeklyEarnings as Cents,
    weeklyRate: weeklyRate as Cents,
    advanceWeeks,
    advancePaid: advancePaid as Cents,
    advanceEstimated,
    owing: owing as Cents,
    notes,
  };
}

/** Ordinary weekly pay from what the employment agreement sets: a salary, or a rate and usual hours. */
export function ordinaryWeeklyPayOf(employee: {
  annualSalary?: Cents | undefined;
  hourlyRate?: Cents | undefined;
  standardHours?: number | undefined;
  payFrequency: "weekly" | "fortnightly" | "four-weekly" | "monthly";
}): Cents {
  if (employee.annualSalary !== undefined && employee.annualSalary > 0) return Math.round(employee.annualSalary / 52) as Cents;
  if (employee.hourlyRate !== undefined && employee.standardHours !== undefined) {
    // Usual hours are per pay period; a week's worth of them.
    const weeks = { weekly: 1, fortnightly: 2, "four-weekly": 4, monthly: 52 / 12 }[employee.payFrequency];
    return Math.round((employee.hourlyRate * employee.standardHours) / weeks) as Cents;
  }
  return 0 as Cents;
}

/**
 * What an hour of ordinary work is paid: the hourly rate, or the salary over
 * the hours usually worked. Null where a salary has no usual hours recorded:
 * 40 is a guess that halves the rate of somebody who works 20.
 */
export function ordinaryHourlyRate(employee: {
  hourlyRate?: Cents | undefined;
  annualSalary?: Cents | undefined;
  weeklyHours?: number | undefined;
}): number | null {
  if (employee.annualSalary !== undefined && employee.annualSalary > 0) {
    return employee.weeklyHours !== undefined && employee.weeklyHours > 0 ? employee.annualSalary / 52 / employee.weeklyHours : null;
  }
  return employee.hourlyRate !== undefined && employee.hourlyRate > 0 ? employee.hourlyRate : null;
}

export interface TerminationLeavePayout {
  gross: Cents;
  extraPayKind: "termination";
  description: string;
  entitledWeeksPay: Cents;
  /** The 8%, before leave paid in advance comes off it. */
  accrued8PercentPay: Cents;
  /** Leave already paid in advance, taken off the 8%. */
  advanceDeducted: Cents;
  /**
   * Paid in advance over what is owed. Shown, never taken from wages here:
   * that needs the employee's written agreement (Wages Protection Act s 5).
   */
  overpaidInAdvance: Cents;
}

/**
 * Build a Holidays Act final-pay termination leave payout from `leaveBalance()`.
 * Returns null when nothing is owed (e.g. pay-as-you-go or zero balance); where
 * leave paid in advance uses up what was owed, `gross` is 0 and it says so.
 *
 * The 8% is of gross earnings since the last anniversary (ss 23 and 25), and
 * gross earnings take in what the final pay brings: the ordinary pay of the
 * last period, when it is not yet in the pay runs the balance was worked from,
 * and the entitled annual holidays being paid out with it (s 25(2)). Leaving
 * either out of the base underpays the 8%.
 */
export function terminationLeavePayout(
  balance: LeaveBalance,
  options: {
    /** The final period's pay other than this payout, when it is not in `balance` yet. */
    finalPeriodGross?: Cents;
  } = {},
): TerminationLeavePayout | null {
  if (balance.payAsYouGo) return null;
  const entitledWeeksPay = Math.round(Math.max(balance.annualWeeks, 0) * balance.weeklyRate) as Cents;
  const base = balance.grossSinceAnniversary + Math.max(0, options.finalPeriodGross ?? 0) + entitledWeeksPay;
  const accrued8PercentPay = Math.round(base * 0.08) as Cents;
  // ss 23 and 25: the 8% is less what was paid for annual holidays in advance.
  const advanceDeducted = Math.min(balance.advancePaid, accrued8PercentPay) as Cents;
  const overpaidInAdvance = (balance.advancePaid - advanceDeducted) as Cents;
  const gross = (entitledWeeksPay + accrued8PercentPay - advanceDeducted) as Cents;
  if (gross <= 0 && balance.advancePaid === 0) return null;
  const parts: string[] = [];
  if (balance.annualWeeks > 0) parts.push(`${balance.annualWeeks.toFixed(2)} wks entitled`);
  if (accrued8PercentPay > 0) parts.push("8% accrued since anniversary");
  if (advanceDeducted > 0) parts.push("less leave paid in advance");
  return {
    gross,
    extraPayKind: "termination",
    description: `Final holiday pay (${parts.join(" + ").replace(" + less", " less") || "leave payout"})`,
    entitledWeeksPay,
    accrued8PercentPay,
    advanceDeducted,
    overpaidInAdvance,
  };
}
