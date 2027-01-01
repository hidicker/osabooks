import { isNoDepreciation } from "./asset-register.js";
import { depreciationSchedule, isFullAtPurchase } from "./assets.js";
import type { FixedAsset } from "./assets.js";
import type { Account } from "./chart.js";
import { financialYear, financialYearOf } from "./dates.js";
import type { FinancialYearOptions } from "./dates.js";
import { postDepreciation } from "./posting.js";
import type { PostedJournal } from "./posting.js";
import type { Transaction } from "./types.js";

/**
 * Depreciation, posted year by year against the right contra account.
 *
 * The charge itself is arithmetic the asset register decides. What this adds
 * is where it lands: a chart carries one accumulated depreciation account per
 * class of asset, and the schedule groups by the asset's own type, so the two
 * have to be matched by name.
 *
 * Matched by scoring rather than by first hit, and the reason is a bug this
 * had: "Roasting Equipment" shares the word *equipment* with "Office
 * Equipment", and taking the first account that matched put an entire year of
 * roasting depreciation against the office contra. The distinctive word is
 * the long one, so a longer match counts for more.
 */
export interface DepreciationJournalsOptions {
  assets: readonly FixedAsset[];
  /** Only the years the transactions reach are posted. */
  transactions: readonly Transaction[];
  chart: readonly Account[];
  /** Where the charge goes when the chart has no account named Depreciation. */
  fallbackExpenseCode?: string;
  /** The expense account chosen for an asset type, by its code, where one was. */
  expenseFor?: (type: string) => string | undefined;
  /**
   * Today, for the year in progress. That year is posted month by month, for
   * the months already finished, rather than as a whole year dated a 31 March
   * still to come: a profit and loss to 30 September then carries six
   * months' depreciation, not twelve. Without it every year is posted whole.
   */
  today?: string;
  /** The books' year end, 31 March (New Zealand's) where not given. */
  yearEnd?: FinancialYearOptions;
  /** Share the year out by days held, as Australia does, not by whole months. */
  byDays?: boolean;
}

/**
 * The account whose name best fits a class of asset.
 *
 * Used for both halves of an asset posting -- the asset account and the
 * accumulated depreciation contra -- because the question is the same one and
 * getting two answers to it is how a class's depreciation ends up credited
 * against another class's contra.
 */
export function bestAccountMatch(
  candidates: readonly Account[],
  type: string,
): Account | undefined {
  const words = type.toLowerCase().split(/\s+/).filter((w) => w.length > 3);
  let best = 0;
  let chosen = candidates[0];
  for (const account of candidates) {
    const name = account.name.toLowerCase();
    const score = words.reduce((sum, w) => (name.includes(w) ? sum + w.length : sum), 0);
    if (score > best) {
      best = score;
      chosen = account;
    }
  }
  return chosen;
}

/** One of the three accounts an asset posts to. */
export type AssetAccountRole = "cost" | "expense" | "accumulated";

export interface AssetAccounts {
  cost?: Account;
  expense?: Account;
  accumulated?: Account;
  /** The ones it needs and has not been given. Only for an asset that says whose it is. */
  missing: AssetAccountRole[];
}

/**
 * The accounts one asset posts to.
 *
 * An asset that says whose it is posts only to the accounts saved on it. One
 * that does not is matched by its type's name, as all were before: two
 * entities with a type of the same name then share one entity's accounts,
 * which is why the asset page asks whose each is.
 */
export function assetAccounts(
  asset: FixedAsset,
  chart: readonly Account[],
  expenseFor?: (type: string) => string | undefined,
): AssetAccounts {
  const coded = (code: string | undefined): Account | undefined =>
    code === undefined || code.trim() === "" ? undefined : chart.find((a) => a.code.trim() === code.trim());
  let cost = coded(asset.assetAccountCode);
  let accumulated = coded(asset.accumulatedDepreciationAccountCode);
  let expense = coded(asset.depreciationAccountCode);
  const missing: AssetAccountRole[] = [];
  if (asset.entityId !== undefined) {
    const depreciates = !isNoDepreciation(asset.method) && !isFullAtPurchase(asset.method);
    if (cost === undefined) missing.push("cost");
    if (depreciates && expense === undefined) missing.push("expense");
    if (depreciates && accumulated === undefined) missing.push("accumulated");
  } else {
    const contras = chart.filter((a) => /accumulated depreciation/i.test(a.name));
    const named = chart.filter((a) => /^depreciation$/i.test(a.name.trim()));
    const ending = (code: string): string => code.replace(/^[0-9]+/, "");
    cost ??= bestAccountMatch(
      chart.filter((a) => /fixed asset/i.test(a.type) && !/accumulated depreciation/i.test(a.name)),
      asset.type,
    );
    accumulated ??= bestAccountMatch(contras, asset.type);
    // The type's own expense account where one was chosen; otherwise the
    // Depreciation account of the asset's entity -- the one whose code ends
    // as the contra's does (416KC beside 711KC) -- or the first there is.
    const beside = accumulated;
    expense ??=
      coded(expenseFor?.(asset.type)) ??
      (beside === undefined ? undefined : named.find((a) => ending(a.code) === ending(beside.code))) ??
      named[0];
  }
  return {
    ...(cost !== undefined ? { cost } : {}),
    ...(expense !== undefined ? { expense } : {}),
    ...(accumulated !== undefined ? { accumulated } : {}),
    missing,
  };
}

/** Assets nothing is posted for, because an account they need is not in the chart. */
export function assetsWithoutAccounts(
  assets: readonly FixedAsset[],
  chart: readonly Account[],
): { asset: FixedAsset; missing: AssetAccountRole[] }[] {
  return assets
    .map((asset) => ({ asset, missing: assetAccounts(asset, chart).missing }))
    .filter((one) => one.missing.length > 0);
}

/**
 * The years depreciation is posted for: every year from the first the bank
 * lines reach through the year today falls in.
 *
 * Only the years the lines themselves reached were posted before, so a year
 * with no lines imported yet -- the start of a year, a quiet company, books
 * brought up to date late -- had no depreciation at all, and nothing said it
 * was missing. Years before the books begin are still left out: the opening
 * balances carry what was charged then.
 */
export function depreciationYears(
  transactions: readonly Transaction[],
  today: string | undefined,
  yearEnd: FinancialYearOptions = {},
): Set<number> {
  const years = new Set(transactions.map((t) => financialYearOf(t.date, yearEnd)));
  if (years.size === 0) return years;
  const first = Math.min(...years);
  const last = today === undefined ? Math.max(...years) : Math.max(financialYearOf(today as never, yearEnd), ...years);
  for (let year = first; year <= last; year++) years.add(year);
  return years;
}

export function depreciationJournals(options: DepreciationJournalsOptions): PostedJournal[] {
  const { assets, transactions, chart } = options;
  if (assets.length === 0) return [];

  const yearEnd = options.yearEnd ?? {};
  const years = [...depreciationYears(transactions, options.today, yearEnd)].sort((a, b) => a - b);

  // Each asset's own accounts, and one charge for those of a type that share
  // them. By type alone, two entities' vans were one charge, to the first.
  interface Group {
    type: string;
    accounts: AssetAccounts;
  }
  const groups = new Map<string, Group>();
  const groupOf = new Map<FixedAsset, string>();
  for (const asset of assets) {
    const accounts = assetAccounts(asset, chart, options.expenseFor);
    // Nothing is posted for an asset with an account missing: `missing` says which.
    if (accounts.missing.length > 0) continue;
    const key = [asset.type, accounts.expense?.code ?? "", accounts.accumulated?.code ?? ""].join("\u0000");
    groupOf.set(asset, key);
    if (!groups.has(key)) groups.set(key, { type: asset.type, accounts });
  }

  const post = (key: string, amount: number, date: string): PostedJournal => {
    const { type, accounts } = groups.get(key)!;
    return postDepreciation({
      name: type,
      expenseCode: accounts.expense?.code ?? options.fallbackExpenseCode ?? "416",
      expenseName: accounts.expense?.name ?? "Depreciation",
      accumulatedCode: accounts.accumulated?.code ?? "",
      accumulatedName: accounts.accumulated?.name ?? `Less Accumulated Depreciation — ${type}`,
      amount,
      date,
    });
  };
  const charged = (to: string, year: number): Map<string, number> => {
    const totals = new Map<string, number>();
    const schedule = depreciationSchedule(
      assets,
      { from: financialYear(year, yearEnd).from, to },
      { byDays: options.byDays === true },
    );
    for (const group of schedule.byType) {
      for (const row of group.rows) {
        const key = groupOf.get(row.asset);
        if (key !== undefined) totals.set(key, (totals.get(key) ?? 0) + row.depreciation);
      }
    }
    return totals;
  };

  const out: PostedJournal[] = [];
  const current = options.today === undefined ? null : financialYearOf(options.today as never, yearEnd);
  for (const year of years) {
    if (year === current && options.today !== undefined) {
      // Month by month, each the change in the year's depreciation to date,
      // so the months always add up to what the schedule says for them --
      // and an asset sold part-way through the year, which takes none that
      // year, has what was charged taken back in the month it went.
      // And on the day of each disposal in it, so what is taken back (or
      // charged to that day) is posted on the day the asset went, as Xero
      // posts it with the disposal, not at the month's end. A day today or
      // before: the sale has happened.
      const span = financialYear(year, yearEnd);
      const disposals = assets
        .map((a) => a.disposed)
        .filter((d): d is NonNullable<typeof d> => d !== null && d >= span.from && d <= span.to && d <= options.today!);
      const points = [...new Set([...monthEndsOfYear(span.from).filter((end) => end < options.today!), ...disposals])].sort();
      let before = new Map<string, number>();
      for (const end of points) {
        const now = charged(end, year);
        for (const key of new Set([...now.keys(), ...before.keys()])) {
          const change = (now.get(key) ?? 0) - (before.get(key) ?? 0);
          if (change !== 0) out.push(post(key, change, end));
        }
        before = now;
      }
      continue;
    }
    const end = financialYear(year, yearEnd).to;
    for (const [key, amount] of charged(end, year)) {
      if (amount !== 0) out.push(post(key, amount, end));
    }
  }
  return out;
}

/** The last day of each of the twelve months from a year's first day. */
/**
 * Depreciation the year in progress will carry that is not posted yet, as an
 * estimate for a report whose period runs past today.
 *
 * The year in progress is posted for the months already ended
 * (`depreciationJournals`), so a full-year report part-way through the year
 * carries only those. This is the rest, to the report's end -- and never past
 * the financial year's end, since next year's depreciation turns on what is
 * bought and sold before then. Nothing is posted: it is said beside the
 * report, marked as an estimate, and kept out of every return.
 *
 * Zero where the report ends before the months still to post, or in a year
 * already over (posted whole at its end), or with nothing to depreciate.
 */
export function depreciationStillToPost(
  assets: readonly FixedAsset[],
  options: {
    today: string;
    to: string;
    /** Optional period start (for Profit & Loss); restricts the estimate to `[from, to]`. */
    from?: string;
    yearEnd?: FinancialYearOptions;
    byDays?: boolean;
    /**
     * The lines `depreciationJournals` was given. It posts only the years they
     * reach, so a year in progress with none of them has nothing posted yet,
     * and the estimate is the whole of it. Absent, the months already ended
     * are taken as posted.
     */
    transactions?: readonly Transaction[];
  },
): { amount: number; to: string; byType: { type: string; amount: number }[] } {
  const yearEnd = options.yearEnd ?? {};
  const year = financialYearOf(options.today as never, yearEnd);
  const span = financialYear(year, yearEnd);
  const to = options.to < span.to ? options.to : span.to;
  const none = { amount: 0, to, byType: [] };
  if (assets.length === 0 || to < options.today) return none;
  if (options.from !== undefined && options.from > span.to) return none;
  const posting =
    options.transactions === undefined || depreciationYears(options.transactions, options.today, yearEnd).has(year);
  // Where the posting stops: the last month end before today, as above.
  let postedTo: string | null = null;
  for (const end of monthEndsOfYear(span.from)) {
    if (!posting || end >= options.today) break;
    postedTo = end;
  }
  // For a partial-year P&L starting after what was already posted, subtract
  // depreciation up to the day before `from` so only months inside [from, to]
  // are estimated.
  let baseline = postedTo;
  if (options.from !== undefined && options.from > span.from) {
    const beforeFrom = dayBefore(options.from);
    if (baseline === null || beforeFrom > baseline) baseline = beforeFrom;
  }
  const schedule = (end: string): Map<string, number> =>
    new Map(depreciationSchedule(assets, { from: span.from, to: end } as never, { byDays: options.byDays === true }).byType.map((g) => [g.type, g.depreciation]));
  const whole = schedule(to);
  const prior = baseline === null ? new Map<string, number>() : schedule(baseline);
  const byType = [...new Set([...whole.keys(), ...prior.keys()])]
    .map((type) => ({ type, amount: (whole.get(type) ?? 0) - (prior.get(type) ?? 0) }))
    .filter((t) => t.amount !== 0);
  return { amount: byType.reduce((s, t) => s + t.amount, 0), to, byType };
}

function dayBefore(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** The last day of each of the twelve months from a year's first day. */
function monthEndsOfYear(start: string): string[] {
  const out: string[] = [];
  const y0 = Number(start.slice(0, 4));
  const m0 = Number(start.slice(5, 7)) - 1;
  for (let i = 0; i < 12; i++) {
    const last = new Date(Date.UTC(y0, m0 + i + 1, 0));
    out.push(last.toISOString().slice(0, 10));
  }
  return out;
}
