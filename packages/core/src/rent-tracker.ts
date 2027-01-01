import type { Cents } from "./money.js";
import type { IsoDate } from "./dates.js";
import type { PostedJournal } from "./posting.js";

/**
 * Rent owed against rent paid, for each tenancy.
 *
 * Not accounting: nothing here posts. It is the landlord's question -- are the
 * tenants up to date? -- answered by setting what was due (from the start
 * date, the frequency and every change of rent) against what the books show
 * arriving in the rent account. Rent in New Zealand is paid in advance, so
 * each period's rent falls due on its first day.
 */

/**
 * How often rent falls due. Four-weekly is its own: rent set by the week and
 * paid every 28 days is thirteen payments a year, not twelve, so calling it
 * monthly shows the tenant ahead or behind when they are neither.
 */
export type RentFrequency = "weekly" | "fortnightly" | "four-weekly" | "monthly";

export interface RentChange {
  /** The first day the amount applies. */
  from: IsoDate;
  /** Rent per period, as the tenant pays it (including GST where charged). */
  amount: Cents;
}

export interface Bond {
  amount: Cents;
  paidOn?: IsoDate | undefined;
  /** Lodged with Tenancy Services (residential), and its bond number. */
  lodgedOn?: IsoDate | undefined;
  reference?: string | undefined;
}

export interface Tenancy {
  id: string;
  entityId: string;
  tenant: string;
  start: IsoDate;
  end?: IsoDate | undefined;
  frequency: RentFrequency;
  /** The rent, and each change to it, in date order or not. */
  rents: RentChange[];
  bond?: Bond | undefined;
  /** Chart codes rent for this tenancy is coded to. */
  accounts: string[];
  /**
   * Words that pick this tenant's payments out of the rent account, where
   * one account holds more than one tenancy -- any one of them, as it was
   * first written. Kept for tenancies saved that way; `sources` replaces it.
   */
  payer?: string | undefined;
  /**
   * Where this tenancy's rent comes from: one line per person or way it is
   * paid -- a second flatmate, a parent paying part of it, Work and Income.
   * A payment is this tenancy's rent when it matches any one line: coded to
   * one of that line's accounts AND mentioning every word that line gives.
   */
  sources?: RentSource[] | undefined;
  /**
   * Payments somebody said are this tenancy's rent, where the books could not
   * tell which of two it was: their bank lines or journals, by id.
   */
  receipts?: string[] | undefined;
  /** The day the tenant was told they were behind, when they have been. */
  toldBehind?: IsoDate | undefined;
}

/** One way a tenancy's rent arrives. */
export interface RentSource {
  /** Chart codes the rent is coded to. */
  accounts: string[];
  /**
   * Words the payment must mention, every one of them, separated by commas:
   * "SMITH, RENT" takes a payment from Smith marked rent and not Smith's
   * other payments. Matched against the narration and line descriptions,
   * ignoring case. Empty takes everything in the accounts.
   */
  mentioning?: string | undefined;
}

function wordsOf(text: string | undefined): string[] {
  return (text ?? "").toLowerCase().split(/[,;]/).map((w) => w.trim()).filter((w) => w !== "");
}

/**
 * The lines a tenancy's rent is matched by. A tenancy saved before there were
 * lines matched any one of its words, so each word becomes a line of its own
 * and it matches exactly what it did.
 */
export function rentSources(tenancy: Tenancy): RentSource[] {
  if (tenancy.sources !== undefined && tenancy.sources.length > 0) return tenancy.sources;
  const words = wordsOf(tenancy.payer);
  if (words.length === 0) return [{ accounts: tenancy.accounts }];
  return words.map((word) => ({ accounts: tenancy.accounts, mentioning: word }));
}

export interface RentPeriod {
  due: IsoDate;
  amount: Cents;
  /** Received on or after this period's due date and before the next. */
  paid: Cents;
  /** Everything due to date less everything paid to date; positive is owed. */
  balance: Cents;
}

export interface RentPosition {
  tenancy: Tenancy;
  asAt: IsoDate;
  periods: RentPeriod[];
  totalDue: Cents;
  totalPaid: Cents;
  /** Positive: behind by this much. Negative: in advance. */
  balance: Cents;
  /** The last day the rent paid covers. */
  paidTo: IsoDate | null;
  /** The balance in periods of the current rent, to one decimal. */
  periodsBehind: number;
  receipts: RentPaid[];
  /** Payments that may be this tenancy's or another's, not counted for either. */
  unclear: RentShared["unclear"];
  notes: string[];
}

function parts(date: IsoDate): [number, number, number] {
  return date.split("-").map(Number) as [number, number, number];
}

function iso(y: number, m: number, d: number): IsoDate {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.toISOString().slice(0, 10);
}

function addDays(date: IsoDate, days: number): IsoDate {
  const [y, m, d] = parts(date);
  return iso(y, m, d + days);
}

function daysBetween(a: IsoDate, b: IsoDate): number {
  const [ay, am, ad] = parts(a);
  const [by, bm, bd] = parts(b);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

/** The nth due date from the start: a month on keeps the day, or the month's last. */
export function rentDueDate(start: IsoDate, frequency: RentFrequency, n: number): IsoDate {
  if (frequency === "weekly") return addDays(start, 7 * n);
  if (frequency === "fortnightly") return addDays(start, 14 * n);
  if (frequency === "four-weekly") return addDays(start, 28 * n);
  const [y, m, d] = parts(start);
  const month = m - 1 + n;
  const year = y + Math.floor(month / 12);
  const mm = (month % 12) + 1;
  const last = new Date(Date.UTC(year, mm, 0)).getUTCDate();
  return iso(year, mm, Math.min(d, last));
}

/**
 * The rent that applies on a date: the latest change on or before it. Before
 * any change, the first rent -- which runs from the start of the tenancy,
 * whatever date it was entered with.
 */
export function rentOn(rents: readonly RentChange[], date: IsoDate): Cents {
  const sorted = [...rents].sort((a, b) => a.from.localeCompare(b.from));
  let amount = sorted[0]?.amount ?? 0;
  for (const r of sorted) if (r.from <= date) amount = r.amount;
  return amount;
}

/** How far before the start a payment still counts: rent paid in advance, or on signing. */
export const PAID_BEFORE_START_DAYS = 90;

/** How long after the end a payment is still taken as rent whatever is owed; after that, only what clears arrears. */
const PAID_AFTER_END_DAYS = 31;

/** What a journal paid a tenancy, by the first of its lines it matches; null when it is none of its rent. */
function rentIn(tenancy: Tenancy): (journal: PostedJournal) => { amount: Cents; byWords: boolean } | null {
  const sources = rentSources(tenancy).map((source) => ({
    accounts: new Set(source.accounts.map((c) => c.trim())),
    words: wordsOf(source.mentioning),
  }));
  return (journal) => {
    // The first line it matches, and only one: a payment matching two lines
    // is still one payment.
    for (const source of sources) {
      let amount = 0;
      const said: string[] = [journal.narration];
      for (const line of journal.lines) {
        if (!source.accounts.has(line.accountCode.trim())) continue;
        // Rent is a credit. Where GST was charged the supply line carries the
        // GST-inclusive amount the tenant actually paid.
        amount += line.taxBase !== undefined ? line.taxBase : -line.amount;
        said.push(line.description);
      }
      if (amount === 0) continue;
      const text = said.join(" ").toLowerCase();
      if (!source.words.every((w) => text.includes(w))) continue;
      return { amount: amount as Cents, byWords: source.words.length > 0 };
    }
    return null;
  };
}

export interface RentPaid {
  /** The bank line or journal it came from. */
  id: string;
  date: IsoDate;
  amount: Cents;
  narration: string;
}

export interface RentShared {
  /** Each tenancy's payments, by its id, in date order. A payment is in one of them only. */
  paid: Map<string, RentPaid[]>;
  /** Payments that could be either of two tenancies' rent: for somebody to say. */
  unclear: { receipt: RentPaid; tenancies: string[] }[];
}

/** All a tenancy with an end is charged, first day to last. */
function wholeTerm(tenancy: Tenancy): Cents {
  return tenancy.end === undefined ? 0 : duesTo(tenancy, tenancy.end).reduce((sum, d) => sum + d.amount, 0);
}

/**
 * Which tenancy each payment of rent is for.
 *
 * Two tenancies of one property are usually coded to one account, and a
 * payment counted for both told a new tenant they were months ahead on the
 * last one's rent. Each payment is given to one:
 *
 *  - the tenancy somebody said it was for, always;
 *  - one whose words it mentions, before one that takes anything in the account;
 *  - of one tenancy after another, the earlier until it is paid up, and then
 *    the next. Arrears paid after the end count, however late;
 *  - and where that does not settle it, neither: it is asked about.
 */
export function shareRent(tenancies: readonly Tenancy[], journals: readonly PostedJournal[]): RentShared {
  const all = [...tenancies]
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((tenancy) => ({ tenancy, match: rentIn(tenancy), said: new Set(tenancy.receipts ?? []), term: wholeTerm(tenancy), paid: [] as RentPaid[], total: 0 }));
  type One = (typeof all)[number];
  const owes = (one: One): Cents => one.term - one.total;
  const unclear: RentShared["unclear"] = [];
  for (const journal of [...journals].sort((a, b) => a.date.localeCompare(b.date))) {
    let could: { one: One; amount: Cents; byWords: boolean }[] = [];
    for (const one of all) {
      const found = one.match(journal);
      if (found !== null) could.push({ one, ...found });
    }
    if (could.length === 0) continue;
    const give = (one: One, amount: Cents): void => {
      one.paid.push({ id: journal.transactionId, date: journal.date, amount, narration: journal.narration });
      one.total += amount;
    };
    const told = could.find((c) => c.one.said.has(journal.transactionId));
    if (told !== undefined) {
      give(told.one, told.amount);
      continue;
    }
    could = could.filter(({ one, amount }) => {
      const { start, end } = one.tenancy;
      // Rent is paid in advance, often before the tenancy starts.
      if (journal.date < addDays(start, -PAID_BEFORE_START_DAYS)) return false;
      if (end === undefined || journal.date <= addDays(end, PAID_AFTER_END_DAYS)) return true;
      // Long after the end, only what clears what is owed.
      return amount > 0 && amount <= owes(one);
    });
    if (could.some((c) => c.byWords)) could = could.filter((c) => c.byWords);
    // An ended tenancy that is paid up is owed nothing more, where another
    // could be: the payment is the next one's.
    const open = could.filter(({ one }) => one.tenancy.end === undefined || owes(one) > 0);
    if (open.length > 0) could = open;
    if (could.length === 0) continue;
    const settled = could.length === 1 ? could[0] : whichRent(could, journal.date, owes);
    if (settled !== undefined) give(settled.one, settled.amount);
    else {
      unclear.push({
        receipt: { id: journal.transactionId, date: journal.date, amount: could[0]!.amount, narration: journal.narration },
        tenancies: could.map((c) => c.one.tenancy.id),
      });
    }
  }
  return { paid: new Map(all.map((one) => [one.tenancy.id, one.paid])), unclear };
}

/** Of the tenancies a payment could be for, the one it is; undefined when it cannot be told. */
function whichRent<T extends { one: { tenancy: Tenancy }; amount: Cents }>(
  could: readonly T[],
  date: IsoDate,
  owes: (one: T["one"]) => Cents,
): T | undefined {
  // So many whole periods of its rent, which is how rent comes.
  const isItsRent = ({ one, amount }: T): boolean => {
    const rent = rentOn(one.tenancy.rents, date < one.tenancy.start ? one.tenancy.start : date);
    return rent > 0 && amount > 0 && amount % rent === 0;
  };
  // Nobody else's tenancy has begun: it is the earlier one's, up to what is owed.
  const begun = could.filter(({ one }) => one.tenancy.start <= date);
  const only = begun.length === 1 ? begun[0] : undefined;
  if (only !== undefined) {
    const { end, rents } = only.one.tenancy;
    // A last payment of the usual rent, for a last period that ran short, too.
    if (end === undefined || only.amount <= owes(only.one) || only.amount === rentOn(rents, date)) return only;
  }
  const fits = could.filter((c) => isItsRent(c) || (c.one.tenancy.end !== undefined && c.amount === owes(c.one)));
  return fits.length === 1 ? fits[0] : undefined;
}

/** Rent received for a tenancy by itself, from what the books posted to its accounts. */
export function rentReceipts(tenancy: Tenancy, journals: readonly PostedJournal[]): RentPaid[] {
  return shareRent([tenancy], journals).paid.get(tenancy.id) ?? [];
}

/**
 * Tenancies whose rent is taken from an account another tenancy's is too,
 * with no words to tell theirs by. Each is named with the ones it shares with.
 */
export function rentWithoutWords(tenancies: readonly Tenancy[]): Map<string, Tenancy[]> {
  const out = new Map<string, Tenancy[]>();
  const open = (t: Tenancy): Set<string> =>
    new Set(rentSources(t).filter((s) => wordsOf(s.mentioning).length === 0).flatMap((s) => s.accounts.map((c) => c.trim())));
  const any = (t: Tenancy): string[] => rentSources(t).flatMap((s) => s.accounts.map((c) => c.trim()));
  for (const t of tenancies) {
    const wide = open(t);
    if (wide.size === 0) continue;
    const others = tenancies.filter((o) => o.id !== t.id && any(o).some((code) => wide.has(code)));
    if (others.length > 0) out.set(t.id, others);
  }
  return out;
}

/** The rent that fell due up to and including a day, period by period. */
function duesTo(tenancy: Tenancy, last: IsoDate): { due: IsoDate; next: IsoDate; amount: Cents }[] {
  const dues: { due: IsoDate; next: IsoDate; amount: Cents }[] = [];
  for (let n = 0; n < 5_000; n++) {
    const due = rentDueDate(tenancy.start, tenancy.frequency, n);
    if (due > last) break;
    const next = rentDueDate(tenancy.start, tenancy.frequency, n + 1);
    let amount = rentOn(tenancy.rents, due);
    // A tenancy ending part way through a period owes that part of it.
    if (tenancy.end !== undefined && tenancy.end < addDays(next, -1)) {
      const days = daysBetween(due, next);
      amount = Math.round((amount * (daysBetween(due, tenancy.end) + 1)) / days);
    }
    dues.push({ due, next, amount });
  }
  return dues;
}

/**
 * Where a tenancy stands on a date.
 *
 * Each period's rent is due on its first day. What was paid is set against
 * what was due, oldest first, so the balance says how far behind or ahead the
 * tenant is, and `paidTo` the last day their payments cover.
 */
export function rentPosition(
  tenancy: Tenancy,
  journals: readonly PostedJournal[],
  asAt: IsoDate,
  /** The other tenancies of these books: a payment that is theirs is not this one's too. */
  others: readonly Tenancy[] = [],
): RentPosition {
  const notes: string[] = [];
  const shared = shareRent([tenancy, ...others.filter((t) => t.id !== tenancy.id)], journals);
  const receipts = (shared.paid.get(tenancy.id) ?? []).filter((r) => r.date <= asAt);
  const last = tenancy.end !== undefined && tenancy.end < asAt ? tenancy.end : asAt;

  const dues = duesTo(tenancy, last);

  let due = 0;
  let paid = 0;
  const periods: RentPeriod[] = dues.map((d, i) => {
    const until = i + 1 < dues.length ? dues[i + 1]!.due : addDays(asAt, 1);
    const inPeriod = receipts
      .filter((r) => (i === 0 ? r.date < until : r.date >= d.due && r.date < until))
      .reduce((s, r) => s + r.amount, 0);
    due += d.amount;
    paid += inPeriod;
    return { due: d.due, amount: d.amount, paid: inPeriod, balance: due - paid };
  });

  // The last day paid for: walk the periods, spending what was paid.
  let left = paid;
  let paidTo: IsoDate | null = null;
  for (let n = 0; n < 5_000 && left > 0; n++) {
    const from = rentDueDate(tenancy.start, tenancy.frequency, n);
    if (tenancy.end !== undefined && from > tenancy.end) break;
    const next = rentDueDate(tenancy.start, tenancy.frequency, n + 1);
    const amount = rentOn(tenancy.rents, from);
    if (amount <= 0) break;
    if (left >= amount) {
      left -= amount;
      paidTo = addDays(next, -1);
    } else {
      const days = daysBetween(from, next);
      paidTo = addDays(from, Math.floor((left / amount) * days) - 1);
      left = 0;
    }
  }
  if (paidTo !== null && tenancy.end !== undefined && paidTo > tenancy.end) paidTo = tenancy.end;

  const balance = due - paid;
  const current = rentOn(tenancy.rents, last);
  if (tenancy.rents.length === 0) notes.push("No rent is set for this tenancy yet.");
  if (receipts.length === 0 && due > 0) {
    notes.push(
      "No rent found in the books for this tenancy. Check the rent account on each line, and that " +
        "a payment mentions every word its line gives.",
    );
  }

  return {
    tenancy,
    asAt,
    periods,
    totalDue: due,
    totalPaid: paid,
    balance,
    paidTo,
    periodsBehind: current > 0 ? Math.round((balance / current) * 10) / 10 : 0,
    receipts,
    unclear: shared.unclear.filter((u) => u.receipt.date <= asAt && u.tenancies.includes(tenancy.id)),
    notes,
  };
}

/**
 * Where a bond stands. A residential landlord must lodge a bond with Tenancy
 * Services within 23 working days of receiving it (Residential Tenancies Act
 * 1986, s 19); this counts weekdays only, a day or two generous over holidays.
 */
export function bondStatus(bond: Bond | undefined, residential: boolean, asAt: IsoDate): string {
  if (bond === undefined || bond.amount <= 0) return "No bond recorded.";
  if (bond.paidOn === undefined) return "Bond not yet paid.";
  if (bond.lodgedOn !== undefined) {
    return `Paid ${bond.paidOn}, lodged ${bond.lodgedOn}${bond.reference ? ` (bond ${bond.reference})` : ""}.`;
  }
  if (!residential) return `Paid ${bond.paidOn}; held by the landlord.`;
  let working = 0;
  let day = bond.paidOn;
  while (day < asAt && working <= 23) {
    day = addDays(day, 1);
    const [y, m, d] = parts(day);
    const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    if (w !== 0 && w !== 6) working += 1;
  }
  return working > 23
    ? `Paid ${bond.paidOn} and not lodged: a residential bond must be lodged with Tenancy Services within 23 working days.`
    : `Paid ${bond.paidOn}; lodge it with Tenancy Services within 23 working days of that.`;
}

/** One rent receipt, as a suggestion reads it. */
export interface RentReceipt {
  date: IsoDate;
  amount: Cents;
  payer: string;
}

/** A tenancy the receipts suggest: the same payer, the same amount, at a steady interval. */
export interface SuggestedTenancy {
  payer: string;
  amount: Cents;
  frequency: RentFrequency;
  /** Days between payments, as they arrived. */
  everyDays: number;
  first: IsoDate;
  last: IsoDate;
  count: number;
}

/**
 * A tenancy the rent receipts point to, for a property with none recorded:
 * one payer paying the same amount at least three times in the half year to
 * their latest payment, at a steady weekly, fortnightly, four-weekly or monthly interval. A
 * suggestion only -- nothing is added until somebody says so.
 */
export function suggestTenancy(receipts: readonly RentReceipt[], today: IsoDate): SuggestedTenancy | null {
  const dayMs = 86_400_000;
  const byPayer = new Map<string, RentReceipt[]>();
  for (const r of receipts) {
    const payer = r.payer.trim();
    if (r.amount <= 0 || payer === "" || r.date > today) continue;
    byPayer.set(payer.toLowerCase(), [...(byPayer.get(payer.toLowerCase()) ?? []), r]);
  }
  let best: SuggestedTenancy | null = null;
  for (const list of byPayer.values()) {
    // The half year up to this payer's latest receipt: books not brought up
    // to date still show the tenancy their lines hold.
    const latest = list.reduce((at, r) => (r.date > at ? r.date : at), "");
    const since = new Date(Date.parse(latest) - 183 * dayMs).toISOString().slice(0, 10);
    const sorted = list.filter((r) => r.date >= since).sort((a, b) => a.date.localeCompare(b.date));
    // The amount paid most often: one short or doubled payment does not
    // decide the rent.
    const tally = new Map<number, number>();
    for (const r of sorted) tally.set(r.amount, (tally.get(r.amount) ?? 0) + 1);
    const [amount, times] = [...tally.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0] ?? [0, 0];
    const same = sorted.filter((r) => r.amount === amount);
    if (times < 3 || same.length < 3) continue;
    const gaps = same.slice(1).map((r, i) => Math.round((Date.parse(r.date) - Date.parse(same[i]!.date)) / dayMs));
    const middle = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)] ?? 0;
    const frequency: RentFrequency | null =
      middle >= 6 && middle <= 8 ? "weekly"
        : middle >= 13 && middle <= 15 ? "fortnightly"
          : middle >= 27 && middle <= 29 ? "four-weekly"
            : middle >= 30 && middle <= 31 ? "monthly"
              : null;
    if (frequency === null) continue;
    // Steady: most gaps within two days of the usual one.
    const steady = gaps.filter((g) => Math.abs(g - middle) <= 2).length;
    if (steady < Math.ceil(gaps.length * 0.6)) continue;
    const found: SuggestedTenancy = {
      payer: same[0]!.payer.trim(),
      amount,
      frequency,
      everyDays: middle,
      // From the first payment of that amount, before the half year too.
      first: list.filter((r) => r.amount === amount).reduce((at, r) => (r.date < at ? r.date : at), same[0]!.date),
      last: same[same.length - 1]!.date,
      count: list.filter((r) => r.amount === amount).length,
    };
    if (best === null || found.count > best.count) best = found;
  }
  return best;
}
