import { findContact } from "./contacts.js";
import type { Contact } from "./contacts.js";
import type { FormDefinition } from "./form-schedules.js";
import type { Cents } from "./money.js";
import type { IsoDate } from "./dates.js";

/**
 * United States federal forms for the people OsaBooks suits best there: landlords
 * (Schedule E, part I, one column per property) and sole proprietors
 * (Schedule C), with the contractors who need a 1099-NEC and the quarterly
 * estimated tax dates.
 *
 * What is here is the arithmetic and the layout, not advice. Federal income
 * tax itself is not worked out: it turns on filing status, other income and
 * deductions these books never see. State returns are not covered.
 */

/** Schedule E, part I: income or loss from one rental real estate property. */
export const SCHEDULE_E: FormDefinition = {
  id: "us-schedule-e",
  title: "Schedule E (Form 1040), Part I",
  lines: [
    { id: "3", title: "3 Rents received", side: "income" },
    { id: "4", title: "4 Royalties received", side: "income" },
    { id: "5", title: "5 Advertising", side: "expense" },
    { id: "6", title: "6 Auto and travel", side: "expense" },
    { id: "7", title: "7 Cleaning and maintenance", side: "expense" },
    { id: "8", title: "8 Commissions", side: "expense" },
    { id: "9", title: "9 Insurance", side: "expense" },
    { id: "10", title: "10 Legal and other professional fees", side: "expense" },
    { id: "11", title: "11 Management fees", side: "expense" },
    { id: "12", title: "12 Mortgage interest paid to banks, etc.", side: "expense" },
    { id: "13", title: "13 Other interest", side: "expense" },
    { id: "14", title: "14 Repairs", side: "expense" },
    { id: "15", title: "15 Supplies", side: "expense" },
    { id: "16", title: "16 Taxes", side: "expense" },
    { id: "17", title: "17 Utilities", side: "expense" },
    { id: "18", title: "18 Depreciation expense or depletion", side: "expense" },
    { id: "19", title: "19 Other", side: "expense" },
  ],
  rules: [
    ["4", /royalt/],
    ["3", /\brent(s|al|als)?\b|\bleas(e|es|ing)\b|tenant/],
    ["13", /credit card|other interest|personal loan/],
    ["12", /interest|mortgage/],
    ["9", /insurance/],
    ["11", /property management|management fee|letting|managing agent/],
    ["8", /commission/],
    ["10", /legal|lawyer|attorney|\baccount(ing|ants?|ancy)\b|bookkeep|tax prep|professional/],
    ["5", /advertis|marketing|listing/],
    ["14", /repair/],
    ["7", /clean|maintenance|garden|lawn|landscap|pest|snow/],
    ["18", /depreciat|amortiz|amortis|depletion/],
    ["16", /\btax(es|ation)?\b|\brates\b|council/],
    ["17", /utilit|electric|power|water|sewer|trash|rubbish|internet|phone/],
    ["15", /supplies|stationery|tools|hardware/],
    ["6", /vehicle|motor|mileage|\bauto|travel|\bcar\b|\btaxis?\b|fuel|parking|airfare|flight|hotel|lodging/],
  ],
  otherIncome: "3",
  otherExpense: "19",
  notes: [
    "Lines 20 (total expenses) and 21 (income or loss) are the totals below. A loss may be limited by the passive activity rules (Form 8582) and the at-risk rules; that is for the return, not these books.",
    "Fair rental days and personal use days (line 2) are not in the books: count them before filing.",
  ],
};

/** Schedule C: profit or loss from business (sole proprietorship). */
export const SCHEDULE_C: FormDefinition = {
  id: "us-schedule-c",
  title: "Schedule C (Form 1040)",
  lines: [
    { id: "1", title: "1 Gross receipts or sales", side: "income" },
    { id: "6", title: "6 Other income", side: "income" },
    { id: "4", title: "4 Cost of goods sold", side: "expense", costOfSales: true },
    { id: "8", title: "8 Advertising", side: "expense" },
    { id: "9", title: "9 Car and truck expenses", side: "expense" },
    { id: "10", title: "10 Commissions and fees", side: "expense" },
    { id: "11", title: "11 Contract labor", side: "expense" },
    { id: "13", title: "13 Depreciation and section 179 expense deduction", side: "expense" },
    { id: "14", title: "14 Employee benefit programs", side: "expense" },
    { id: "15", title: "15 Insurance (other than health)", side: "expense" },
    { id: "16a", title: "16a Interest: Mortgage (paid to banks, etc.)", side: "expense" },
    { id: "16b", title: "16b Interest: Other", side: "expense" },
    { id: "17", title: "17 Legal and professional services", side: "expense" },
    { id: "18", title: "18 Office expense", side: "expense" },
    { id: "19", title: "19 Pension and profit-sharing plans", side: "expense" },
    { id: "20a", title: "20a Rent or lease: Vehicles, machinery, and equipment", side: "expense" },
    { id: "20b", title: "20b Rent or lease: Other business property", side: "expense" },
    { id: "21", title: "21 Repairs and maintenance", side: "expense" },
    { id: "22", title: "22 Supplies (not included in Part III)", side: "expense" },
    { id: "23", title: "23 Taxes and licenses", side: "expense" },
    { id: "24a", title: "24a Travel", side: "expense" },
    { id: "24b", title: "24b Deductible meals", side: "expense", share: 0.5 },
    { id: "25", title: "25 Utilities", side: "expense" },
    { id: "26", title: "26 Wages (less employment credits)", side: "expense" },
    { id: "27a", title: "27a Other expenses", side: "expense" },
    // Not a line on the form: entertainment has been 0% deductible since 2018
    // (IRC 274(a)), so it is shown, and claimed nowhere.
    { id: "entertainment", title: "Entertainment (not deductible)", side: "expense", share: 0 },
  ],
  rules: [
    ["6", /interest income|interest received|other income|refund|\bgrants?\b|rebate/],
    ["1", /sales|revenue|receipts|fees|income|turnover/],
    ["4", /cost of goods|cost of sales|cost of labou?r|purchases|inventory|\bstock\b/],
    ["16a", /mortgage/],
    ["16b", /interest/],
    ["14", /health insurance|benefit/],
    ["15", /insurance/],
    ["23", /\btax(es|ation)?\b|licen|permit|registration/],
    ["19", /pension|401|retirement|profit.sharing/],
    ["26", /wage|salar|payroll/],
    ["11", /contract|subcontract|freelanc/],
    ["10", /commission|merchant fee|processing fee|platform fee/],
    ["17", /legal|lawyer|attorney|\baccount(ing|ants?|ancy)\b|bookkeep|professional/],
    ["8", /advertis|marketing|promotion/],
    ["13", /depreciat|amortiz|amortis|section 179/],
    ["20a", /\b(rent(s|al|als)?|leas(e|es|ing)|hire)\b.*(equipment|machinery|vehicle)|(equipment|machinery|vehicle).*\b(rent(s|al|als)?|leas(e|es|ing)|hire)\b/],
    ["9", /vehicle|motor|mileage|\bcar\b|\bauto|truck|fuel|parking/],
    ["20b", /\brent(s|al|als)?\b|\bleas(e|es|ing)\b/],
    ["21", /repair|maintenance/],
    ["22", /supplies|materials|small tools/],
    // Meals first: QuickBooks' own "Meals and Entertainment" account is mostly
    // meals, and goes on line 24b with a note to take entertainment out.
    ["24b", /meal|food|restaurant/],
    ["entertainment", /entertain/],
    ["24a", /travel|airfare|flight|hotel|accommodation|lodging|\btaxis?\b/],
    ["25", /utilit|electric|power|water|internet|phone|telephone/],
    ["18", /office|postage|stationery|software|subscription/],
  ],
  otherIncome: "1",
  otherExpense: "27a",
  notes: [
    "Line 24b allows half of business meals with a documented business purpose; the full amount spent is shown beside it. Entertainment is not deductible at all (IRC 274(a)): an account for meals and entertainment together is put on line 24b, and any entertainment in it needs taking out.",
    "Business use of your home (line 30, Form 8829 or the simplified method) is not in the books: work it out before filing.",
    "Self-employment tax (Schedule SE) is due on net earnings of $400 or more.",
    // An estimated tax payment to the IRS coded to Taxes and licenses went on
    // line 23 with no word (6 Dec 2026).
    "Line 23 is for the business's own taxes and licenses. Federal income tax and self-employment tax, including estimated tax paid to the IRS, are the owner's and never deductible here: code those payments to Owner draws.",
  ],
};

/**
 * The four estimated tax payment dates for a calendar tax year. A person
 * (Form 1040-ES): 15 April, 15 June and 15 September of the year, and 15
 * January of the next. A corporation (Form 1120-W): the 15th of the 4th, 6th,
 * 9th and 12th months, so the last is 15 December of the same year. A date on
 * a weekend or colliding legal holiday (Martin Luther King Jr. Day in January,
 * DC Emancipation Day in April) moves to the next business day.
 */
export function estimatedTaxDates(year: number, payer: "individual" | "corporation" = "individual"): IsoDate[] {
  const isTaxHoliday = (at: Date): boolean => {
    const m = at.getUTCMonth() + 1;
    const d = at.getUTCDate();
    const dow = at.getUTCDay();
    // Martin Luther King Jr. Day: third Monday in January (day 15..21).
    if (m === 1 && dow === 1 && d >= 15 && d <= 21) return true;
    // DC Emancipation Day (16 April; observed Fri 15 Apr if Sat, Mon 17 Apr if Sun).
    if (m === 4) {
      const apr16Dow = new Date(Date.UTC(at.getUTCFullYear(), 3, 16)).getUTCDay();
      const observed = apr16Dow === 6 ? 15 : apr16Dow === 0 ? 17 : 16;
      if (d === observed) return true;
    }
    return false;
  };
  const roll = (date: string): IsoDate => {
    const at = new Date(`${date}T00:00:00Z`);
    while (at.getUTCDay() === 0 || at.getUTCDay() === 6 || isTaxHoliday(at)) {
      at.setUTCDate(at.getUTCDate() + 1);
    }
    return at.toISOString().slice(0, 10);
  };
  const last = payer === "corporation" ? `${year}-12-15` : `${year + 1}-01-15`;
  return [`${year}-04-15`, `${year}-06-15`, `${year}-09-15`, last].map(roll);
}

/**
 * The payments to one person in a year over which a Form 1099-NEC is due.
 *
 * $600 through payments made in 2025. The One Big Beautiful Bill Act (2025)
 * raised it to $2,000 for payments made in 2026, indexed for inflation from
 * 2027 ($2,100 in 2027 per Rev. Proc. 2026-35).
 */
export function nec1099Threshold(year: number): Cents {
  if (year <= 2025) return 60_000;
  if (year === 2026) return 200_000;
  return 210_000;
}

export interface ContractorPayment {
  payee: string;
  date: IsoDate;
  /** Positive, the amount paid. */
  amount: Cents;
}

export interface ContractorTotal {
  /** The contact's name as it is now, or the name as it was paid. */
  payee: string;
  total: Cents;
  payments: number;
  /** Over the threshold, so a 1099-NEC is due (unless the payee is a corporation). */
  due: boolean;
  /** Other payees here whose name is the same but for capitals, punctuation or "Ltd" for "Limited". */
  alike?: string[];
  /** Not due alone, and due if those others are the same person. */
  dueWithAlike?: true;
}

/** A name with only what tells two businesses apart: "JO LTD." and "Jo Limited" are one. */
function plainName(name: string): string {
  const same: Record<string, string> = { limited: "ltd", incorporated: "inc", corporation: "corp", company: "co", and: "" };
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’.]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .map((word) => same[word] ?? word)
    .join("");
}

/**
 * Each contractor's total for a calendar year, largest first, with whether a
 * 1099-NEC is due. Payments by card or through a payment network are reported
 * by the network on a 1099-K instead, which the books cannot tell apart; they
 * are counted here, and the note says so.
 *
 * One person is one contact, or one tax number over several contacts. Names
 * that only look alike are never added together here: two people can share a
 * name. They are pointed out, and whoever knows joins the contacts.
 */
export function contractorTotals(
  payments: readonly ContractorPayment[],
  year: number,
  contacts: readonly Contact[] = [],
): ContractorTotal[] {
  const threshold = nec1099Threshold(year);
  const totals = new Map<string, ContractorTotal>();
  for (const payment of payments) {
    if (!payment.date.startsWith(String(year))) continue;
    const name = payment.payee.trim();
    if (name === "") continue;
    const contact = findContact(contacts, name);
    // A masked number (***-**-1234) is shared by many people, so only a whole one counts.
    const number = /^[\d\s-]+$/.test(contact?.taxId ?? "") ? (contact?.taxId ?? "").replace(/\D/g, "") : "";
    const key = number.length === 9 ? `tax:${number}` : contact !== undefined ? `contact:${contact.id}` : `name:${name}`;
    const held = totals.get(key) ?? { payee: contact?.name ?? name, total: 0, payments: 0, due: false };
    held.total += payment.amount;
    held.payments += 1;
    totals.set(key, held);
  }
  for (const one of totals.values()) one.due = one.total >= threshold;
  const byName = new Map<string, ContractorTotal[]>();
  for (const one of totals.values()) {
    const plain = plainName(one.payee);
    if (plain !== "") byName.set(plain, [...(byName.get(plain) ?? []), one]);
  }
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    const together = group.reduce((sum, one) => sum + one.total, 0);
    for (const one of group) {
      one.alike = group.filter((other) => other !== one).map((other) => other.payee);
      if (!one.due && together >= threshold) one.dueWithAlike = true;
    }
  }
  return [...totals.values()].sort((a, b) => b.total - a.total);
}

/**
 * Social Security's wage base by year: the most of a person's earnings that
 * the 12.4% applies to. 2026 and 2027 as announced by the SSA.
 */
const SS_WAGE_BASE: Readonly<Record<number, Cents>> = {
  2025: 17_610_000,
  2026: 18_450_000,
  2027: 19_230_000,
};

export interface SelfEmploymentTax {
  /** Net earnings from self-employment, as given. */
  earnings: Cents;
  /** 92.35% of it: what the tax is worked on. */
  taxable: Cents;
  socialSecurity: Cents;
  medicare: Cents;
  /** The 0.9% above $200,000, for a single filer. */
  additionalMedicare: Cents;
  /** What goes on Schedule SE line 12, plus the additional Medicare. */
  total: Cents;
  /** Half of the 15.3% (not the additional Medicare): deducted from income. */
  deduction: Cents;
}

/**
 * Self-employment tax on net earnings from self-employment (Schedule SE).
 *
 * Nothing under $400 net. Otherwise 92.35% of the earnings, with 12.4% on up
 * to the wage base and 2.9% on all of it. Null for a year whose wage base is
 * not held, rather than a figure from last year's.
 */
export function selfEmploymentTax(earnings: Cents, year: number): SelfEmploymentTax | null {
  const base = SS_WAGE_BASE[year];
  if (base === undefined) return null;
  if (earnings < 40_000) {
    return { earnings, taxable: 0, socialSecurity: 0, medicare: 0, additionalMedicare: 0, total: 0, deduction: 0 };
  }
  const taxable = Math.round(earnings * 0.9235);
  const socialSecurity = Math.round(Math.min(taxable, base) * 0.124);
  const medicare = Math.round(taxable * 0.029);
  const additionalMedicare = Math.round(Math.max(0, taxable - 20_000_000) * 0.009);
  return {
    earnings,
    taxable,
    socialSecurity,
    medicare,
    additionalMedicare,
    total: socialSecurity + medicare + additionalMedicare,
    deduction: Math.round((socialSecurity + medicare) / 2),
  };
}

interface Bracket {
  /** The top of the bracket, in cents; null for the last. */
  upTo: Cents | null;
  rate: number;
}

/** Single filers' ordinary income brackets and standard deduction, by year. */
const SINGLE: Readonly<Record<number, { standardDeduction: Cents; brackets: readonly Bracket[] }>> = {
  2025: {
    standardDeduction: 1_575_000,
    brackets: [
      { upTo: 1_192_500, rate: 0.1 },
      { upTo: 4_847_500, rate: 0.12 },
      { upTo: 10_335_000, rate: 0.22 },
      { upTo: 19_730_000, rate: 0.24 },
      { upTo: 25_052_500, rate: 0.32 },
      { upTo: 62_635_000, rate: 0.35 },
      { upTo: null, rate: 0.37 },
    ],
  },
  2026: {
    standardDeduction: 1_610_000,
    brackets: [
      { upTo: 1_240_000, rate: 0.1 },
      { upTo: 5_040_000, rate: 0.12 },
      { upTo: 10_570_000, rate: 0.22 },
      { upTo: 20_177_500, rate: 0.24 },
      { upTo: 25_622_500, rate: 0.32 },
      { upTo: 64_060_000, rate: 0.35 },
      { upTo: null, rate: 0.37 },
    ],
  },
  // Rev. Proc. 2026-35.
  2027: {
    standardDeduction: 1_660_000,
    brackets: [
      { upTo: 1_280_000, rate: 0.1 },
      { upTo: 5_202_500, rate: 0.12 },
      { upTo: 10_912_500, rate: 0.22 },
      { upTo: 20_832_500, rate: 0.24 },
      { upTo: 26_455_000, rate: 0.32 },
      { upTo: 66_137_500, rate: 0.35 },
      { upTo: null, rate: 0.37 },
    ],
  },
};

export interface UsIncomeTax {
  standardDeduction: Cents;
  taxableIncome: Cents;
  tax: Cents;
}

/**
 * Federal income tax on taxable income for a single filer, with the standard
 * deduction. An estimate: other income, the 20% qualified business income
 * deduction, credits and a different filing status are the return's. Null for
 * a year whose brackets are not held.
 */
export function usIncomeTaxSingle(income: Cents, year: number): UsIncomeTax | null {
  const table = SINGLE[year];
  if (table === undefined) return null;
  const taxableIncome = Math.max(0, income - table.standardDeduction);
  let tax = 0;
  let from = 0;
  for (const bracket of table.brackets) {
    const top = bracket.upTo ?? Number.POSITIVE_INFINITY;
    if (taxableIncome > from) tax += (Math.min(taxableIncome, top) - from) * bracket.rate;
    from = top;
  }
  return { standardDeduction: table.standardDeduction, taxableIncome, tax: Math.round(tax) };
}

/**
 * The qualified business income deduction's threshold for a single filer
 * (all returns but married filing jointly): Form 8995 instructions for 2025,
 * Rev. Proc. 2025-32 for 2026, Rev. Proc. 2026-35 for 2027.
 */
const QBI_THRESHOLD: Readonly<Record<number, Cents>> = {
  2025: 19_730_000,
  2026: 20_175_000,
  2027: 20_830_000,
};

/**
 * Section 199A(i) minimum active QBI deduction and eligibility threshold by year:
 * $400 on QBI >= $1,000 in 2026 (OBBBA), indexed to $415 on QBI >= $1,030 in 2027
 * (Rev. Proc. 2026-35).
 */
const QBI_MINIMUM: Readonly<Record<number, { minQbi: Cents; minDeduction: Cents }>> = {
  2026: { minQbi: 100_000, minDeduction: 40_000 },
  2027: { minQbi: 103_000, minDeduction: 41_500 },
};

export interface QbiDeduction {
  /** Form 8995 line 15: what comes off taxable income (Form 1040 line 13a). */
  deduction: Cents;
  /** Over the threshold, Form 8995-A's limits apply and are not worked out here. */
  overThreshold: boolean;
  threshold: Cents;
}

/**
 * The 20% qualified business income deduction by Form 8995, for taxable
 * income (before the deduction) at or under the threshold: the smaller of 20%
 * of qualified business income and 20% of taxable income before it. From
 * 2026, subject to the section 199A(i) inflation-indexed minimum deduction
 * ($400 on QBI >= $1,000 in 2026; $415 on QBI >= $1,030 in 2027). Null for a
 * year whose threshold is not held.
 */
export function usQbiDeduction(qbi: Cents, taxableBeforeQbi: Cents, year: number): QbiDeduction | null {
  const threshold = QBI_THRESHOLD[year];
  if (threshold === undefined) return null;
  const overThreshold = taxableBeforeQbi > threshold;
  if (overThreshold || qbi <= 0 || taxableBeforeQbi <= 0) return { deduction: 0, overThreshold, threshold };
  let deduction = Math.min(Math.round(qbi * 0.2), Math.round(taxableBeforeQbi * 0.2));
  const floor = QBI_MINIMUM[year];
  if (floor !== undefined && qbi >= floor.minQbi) {
    deduction = Math.min(Math.max(deduction, floor.minDeduction), taxableBeforeQbi);
  }
  return { deduction, overThreshold, threshold };
}
