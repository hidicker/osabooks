import type { IsoDate } from "./dates.js";
import type { Cents } from "./money.js";
import type { PostedJournal, PostedLine } from "./posting.js";
import type { PostedPart } from "./posted-ledger.js";
import type { LockDates } from "./lock-dates.js";
import { firstOpenDay } from "./lock-dates.js";
import { activeEntries, entriesForSource } from "./posted-ledger.js";
import { entriesNow } from "./posted-recodes.js";

/** What the catch-ups are worked out against. */
export interface CatchUpOptions {
  asAt: IsoDate;
  locks?: LockDates | undefined;
  /** The last day of the financial year a date is in. */
  yearEndOf: (date: IsoDate) => IsoDate;
}

/**
 * Depreciation already posted at a date that the register now works out
 * differently -- an asset added or backdated after the date was posted, one
 * removed, a rate changed -- as a top-up journal for the difference.
 *
 * Depreciation posts one journal per expense account and date, and a run
 * leaves a posted one as it is (Principle P4), so before this an asset added
 * later never had its depreciation for those dates posted at all: only "Check
 * against the books" showed it. The posted journal is never touched (P2, P3);
 * the difference is posted beside it under its own name, dated with it, or on
 * the first open day where the year lock has closed that date (P6).
 */
function depreciationTopUps(journals: readonly PostedJournal[], posted: PostedPart, options: CatchUpOptions): PostedJournal[] {
  const { asAt, locks, yearEndOf } = options;
  const lockYear = locks?.year;
  const isTopUp = (ref: string): boolean => ref.includes(":topup:");
  const wanted = new Map<string, PostedJournal[]>();
  for (const journal of journals) {
    const ref = journal.transactionId;
    wanted.set(ref, [...(wanted.get(ref) ?? []), journal]);
  }
  const active = activeEntries(posted);
  // A date posted for an asset since removed is caught up too, to nothing --
  // except mid-year monthly entries in a finished financial year that has
  // rolled over to a single year-end journal (or is year-locked).
  for (const entry of active) {
    if (entry.source === "depreciation" && entry.sourceRef.startsWith("depreciation:") && !isTopUp(entry.sourceRef) && entry.date <= asAt) {
      if (wanted.has(entry.sourceRef)) continue;
      const fyEnd = yearEndOf(entry.date);
      const code = entry.sourceRef.split(":")[1] ?? "";
      if (entry.date < fyEnd && (wanted.has(`depreciation:${code}:${fyEnd}`) || (lockYear !== undefined && fyEnd <= lockYear))) {
        continue;
      }
      wanted.set(entry.sourceRef, []);
    }
  }
  // A date in a locked year posted to one account and now due to another: an
  // asset has been given to its right entity since. Where the date's charge
  // comes to the same, that year stays as it was filed. Where it does not, all
  // of the difference goes on the open day: the old account's charge taken
  // back and the new one's put in, never the first without the second.
  const late = lockedDepreciationDates(posted, lockYear);
  const sumAt = new Map<string, number>();
  const charge = (ref: string, lines: readonly PostedLine[], sign: number): void => {
    const [, code, date] = ref.split(":");
    if (date === undefined || !late.has(date)) return;
    const cents = lines.reduce((sum, l) => (l.accountCode.trim() === code ? sum + l.amount : sum), 0);
    sumAt.set(date, (sumAt.get(date) ?? 0) + sign * cents);
  };
  for (const [ref, group] of wanted) for (const journal of group) charge(ref, journal.lines, 1);
  for (const entry of active) if (entry.source === "depreciation") charge(entry.sourceRef, entry.lines, -1);
  const moved = new Set(
    [...wanted]
      .filter(([ref, group]) => group.length > 0 && entriesForSource(posted, ref).length === 0)
      .map(([ref]) => ref.split(":")[2] ?? "")
      .filter((date) => late.has(date) && sumAt.get(date) === 0),
  );
  for (const ref of [...wanted.keys()]) if (moved.has(ref.split(":")[2] ?? "")) wanted.delete(ref);
  const open = firstOpenDay(locks);
  const everUsed = new Set(entriesNow(posted).map((e) => e.sourceRef));
  const out: PostedJournal[] = [];
  for (const [ref, group] of wanted) {
    // Not currently posted under its own name (including after a cross-date
    // reversal): the run posts the primary journal whole rather than topping up.
    if (entriesForSource(posted, ref).length === 0 && !late.has(ref.split(":")[2] ?? "")) continue;
    const mine = active.filter((e) => e.sourceRef === ref || e.sourceRef.startsWith(`${ref}:topup:`));
    const names = new Map<string, string>();
    const sums = new Map<string, number>();
    for (const journal of group) {
      for (const line of journal.lines) {
        names.set(line.accountCode, line.accountName);
        sums.set(line.accountCode, (sums.get(line.accountCode) ?? 0) + line.amount);
      }
    }
    for (const entry of mine) {
      for (const line of entry.lines) {
        if (!names.has(line.accountCode)) names.set(line.accountCode, line.accountName);
        sums.set(line.accountCode, (sums.get(line.accountCode) ?? 0) - line.amount);
      }
    }
    const lines: PostedLine[] = [...sums]
      .filter(([, cents]) => cents !== 0)
      .map(([code, cents]) => ({
        accountCode: code,
        accountName: names.get(code) ?? code,
        amount: cents as Cents,
        taxType: "NONE",
        description: "Depreciation catch-up",
      }));
    if (lines.length < 2 || lines.reduce((s, l) => s + l.amount, 0) !== 0) continue;
    let n = 1;
    while (everUsed.has(`${ref}:topup:${n}`)) n += 1;
    const date = (group[0]?.date ?? mine[0]!.date) as IsoDate;
    const when = lockYear !== undefined && date <= lockYear ? open : date;
    if (when === undefined || when > asAt) continue;
    const what = group[0]?.narration.replace(/^Depreciation — /, "") ?? "assets no longer held";
    out.push({
      transactionId: `${ref}:topup:${n}`,
      date: when,
      narration: `Depreciation catch-up for ${date} — ${what}`,
      lines,
      source: "depreciation",
      taxBasis: "both",
    });
  }
  return out;
}

/** Dates inside the year lock that depreciation has been posted for. */
function lockedDepreciationDates(posted: PostedPart, lockYear: IsoDate | undefined): Set<string> {
  if (lockYear === undefined) return new Set();
  return new Set(
    activeEntries(posted)
      .filter((e) => e.source === "depreciation" && e.sourceRef.startsWith("depreciation:"))
      .map((e) => e.sourceRef.split(":")[2] ?? "")
      .filter((date) => date !== "" && date <= lockYear),
  );
}

/**
 * The depreciation a run would post, of what is `due` by now: each date's own
 * journals, and the top-ups for dates posted since changed. A charge new to a
 * locked date cannot be posted on it, so the top-ups carry it.
 */
export function depreciationWithCatchUps(due: readonly PostedJournal[], posted: PostedPart, options: CatchUpOptions): PostedJournal[] {
  const late = lockedDepreciationDates(posted, options.locks?.year);
  const primary = due.filter((j) => !late.has(j.date) || entriesForSource(posted, j.transactionId).length > 0);
  return [...primary, ...depreciationTopUps(due, posted, options)];
}
