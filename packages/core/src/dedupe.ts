import { daysBetween } from "./dates.js";
import { decodeEntities } from "./text.js";
import { amountKeyText } from "./money.js";
import type { Transaction } from "./types.js";
import { isRegisterEntry } from "./register.js";

/**
 * Deduplication.
 *
 * Bank exports overlap. Downloading "last 3 months" every month means each
 * transaction arrives two or three times, and a statement re-exported after a
 * correction arrives again with a different serial. Getting this wrong in
 * either direction is expensive: a false duplicate silently deletes a real
 * expense from a tax return, and a missed duplicate double-counts income.
 *
 * So this stage never deletes. It classifies, and everything uncertain is
 * surfaced for a human to decide. A line it is sure enough of to leave out is
 * handed back in `setAside`, for the caller to keep where it can be seen and
 * brought back.
 */

/**
 * Field separator that cannot appear in a bank field, so keys never collide.
 *
 * With a printable separator, ["a b", "c"] and ["a", "b c"] would build the
 * same key, and two unrelated transactions would be reported as duplicates.
 */
const SEP = "\u0000";

/**
 * The strict identity of a transaction.
 *
 * Every field the bank gave us that describes what happened, including the
 * account it happened on: the same amount to the same payee on two different
 * accounts is two transactions, not one. A name kept with its "&amp;", as OFX
 * files once came in, is the same line as one read since with an "&".
 */
export function dedupeKey(transaction: Transaction): string {
  return [
    transaction.account,
    transaction.date,
    amountKeyText(transaction.amount, transaction.currency),
    transaction.currency,
    transaction.serial,
    transaction.trn,
    decodeEntities(transaction.particulars),
    transaction.code,
    transaction.reference,
    decodeEntities(transaction.otherParty),
    String(transaction.occurrence),
  ].join(SEP);
}

/**
 * Identity ignoring the bank's own sequence numbers.
 *
 * Serial, transaction code and reference are assigned at export time and can
 * differ between two exports of the same transaction. Two rows matching on
 * this key but not on `dedupeKey` are near-certainly the same transaction seen
 * twice, but near-certainly is not certainly, so they are flagged not dropped.
 */
export function looseKey(transaction: Transaction): string {
  return [
    transaction.account,
    transaction.date,
    amountKeyText(transaction.amount, transaction.currency),
    transaction.currency,
    decodeEntities(transaction.particulars),
    transaction.code,
    decodeEntities(transaction.otherParty),
    String(transaction.occurrence),
  ].join(SEP);
}

/**
 * Identity ignoring the date too, for the case where one feed reports a
 * transaction on its transaction date and another on its processed date.
 */
function adjacencyKey(transaction: Transaction): string {
  return [
    transaction.account,
    amountKeyText(transaction.amount, transaction.currency),
    transaction.currency,
    decodeEntities(transaction.particulars),
    transaction.code,
    decodeEntities(transaction.otherParty),
  ].join(SEP);
}

/**
 * Identity ignoring who the bank says it was paid to.
 *
 * A feed and a downloaded file name the same payee differently -- "Inland
 * Revenue" against "REVENUE DEPARTMENT" -- and a feed folds the reference
 * fields into its description as well. So the payee, which tells two exports
 * of the same file apart perfectly well, tells two *sources* nothing.
 *
 * What both carry identically is what the person paying typed: the
 * particulars, the code and the reference. With the account, date and amount
 * that is enough to recognise the same transaction arriving twice by two
 * routes -- which is the case somebody moving from downloads to a feed is in.
 *
 * Flagged and never dropped. On a card purchase all three are empty, and two
 * coffees of the same price on the same day would look identical.
 */
function crossSourceKey(transaction: Transaction): string {
  return [
    transaction.account,
    amountKeyText(transaction.amount, transaction.currency),
    transaction.currency,
    decodeEntities(transaction.particulars),
    transaction.code,
    transaction.reference,
  ].join(SEP);
}

/**
 * How far apart two sources may date the same transaction.
 *
 * A feed dates a transaction when it happened; a bank's own export dates it
 * when it processed. Measured across the real overlap, the gap is one day for
 * most, and runs to five for card purchases, which settle over several
 * business days. Past that it falls to nothing until a fortnight out, where
 * the matches are different transactions that happen to share an amount.
 *
 * So five, from the shape of the data rather than from a guess: it is where
 * the settlement lag stops and coincidence starts.
 */
const CROSS_SOURCE_DAYS = 5;

/**
 * The same account, amount and payee, however the two spelled the payee.
 *
 * Used to ask whether a pair is the *only* pair of its kind nearby, which is
 * what makes it safe to treat two rows with no reference as one transaction.
 */
function payeeKey(transaction: Transaction): string {
  return [
    transaction.account,
    amountKeyText(transaction.amount, transaction.currency),
    transaction.currency,
    transaction.otherParty.toLowerCase().replace(/\s+/g, " ").trim(),
  ].join(SEP);
}

export type DedupeStatus = "unique" | "duplicate" | "review";

export interface DedupeEntry {
  transaction: Transaction;
  status: DedupeStatus;
  /** Plain-English explanation, shown next to the row in the UI. */
  reason: string;
  /** Id of the transaction this one duplicates, when status is not `unique`. */
  duplicateOf?: string;
}

/**
 * A line left out because another source had already brought it.
 *
 * Kept whole rather than as an id, for two reasons: it can be shown and put
 * back, and it is what says the line it matched is spoken for. Without the
 * second, one payment held from the feed absorbed every later one like it,
 * an import at a time.
 */
export interface SetAsideLine {
  transaction: Transaction;
  /**
   * Id of the line kept in its place. The same id as the line's own where the
   * two sources agreed in every field: there is nothing to bring back then,
   * but the line kept is still spoken for.
   */
  duplicateOf: string;
  reason: string;
}

export interface DedupeResult {
  /** Transactions to carry forward: everything not classified as `duplicate`. */
  kept: Transaction[];
  /** One entry per input transaction, in input order. */
  entries: DedupeEntry[];
  /** Lines left out as another source's copy, and not already set aside. */
  setAside: SetAsideLine[];
  stats: {
    total: number;
    unique: number;
    duplicate: number;
    review: number;
  };
}

export interface DedupeOptions {
  /**
   * Strict keys whose repeats are real: a standing order paid twice in one
   * day, two identical coffees. Rows matching these are always kept.
   *
   * This replaces the workbook's hand-maintained "Legitimate Duplicates"
   * column, and it is the one piece of dedupe state the user owns.
   */
  legitimateDuplicates?: Iterable<string>;
  /**
   * Flag transactions matching on everything but date that fall within this
   * many days of each other. Applied only to rows with no serial and no
   * reference, because those feeds -- cards and loans -- have nothing better
   * to match on. Set to 0 to disable.
   */
  adjacentDays?: number;
  /** Lines set aside before now. Each still takes up the line it matched. */
  setAside?: readonly SetAsideLine[];
  /**
   * Ids of lines already in the books. One is asked about, never left out on a
   * match between two sources: it has been counted, and may have been coded.
   */
  held?: ReadonlySet<string>;
}

interface CrossPair {
  keeper: Transaction;
  /** Whether it can be left out without asking. */
  certain: boolean;
  /** Why not, as the end of a sentence, when it cannot. */
  doubt: string;
}

/** Which route a line came by. Books made elsewhere may hold lines that do not say. */
const importerOf = (t: Transaction): string => (t.source as Transaction["source"] | undefined)?.importer ?? "";

const samePayee = (a: Transaction, b: Transaction): boolean => payeeKey(a) === payeeKey(b);

/**
 * Which lines are another source's copy of an earlier one, paired one to one.
 *
 * One payment can only be one payment: a line kept from the feed answers for
 * one line of a file, and three rents of 100.00 in a week stay three. Nearest
 * dates are paired first, and the earlier line in the list is the one kept.
 *
 * A pair is certain only when nothing else could explain it:
 *  - there is something in common besides an amount on a day;
 *  - no line like them nearby, in either source, is left without a partner;
 *  - both sources reach both dates. A file that ends on the 1st and a feed
 *    that starts on the 4th cannot show whether there was one payment or two.
 */
function pairSources(
  lines: readonly Transaction[],
  settled: readonly SetAsideLine[],
  isAllowed: (transaction: Transaction) => boolean,
): Map<Transaction, CrossPair> {
  const all = [...lines, ...settled.map((one) => one.transaction)];
  const near = (a: Transaction, b: Transaction): boolean =>
    Math.abs(daysBetween(a.date, b.date)) <= CROSS_SOURCE_DAYS;

  // The dates each source covers on each account.
  const reach = new Map<string, { from: string; to: string }>();
  const reachKey = (t: Transaction): string => `${importerOf(t)}${SEP}${t.account}`;
  for (const t of all) {
    const held = reach.get(reachKey(t));
    if (held === undefined) reach.set(reachKey(t), { from: t.date, to: t.date });
    else {
      if (t.date < held.from) held.from = t.date;
      if (t.date > held.to) held.to = t.date;
    }
  }
  const reaches = (source: Transaction, date: string): boolean => {
    const held = reach.get(reachKey(source));
    return held !== undefined && held.from <= date && date <= held.to;
  };

  const groups = new Map<string, Transaction[]>();
  for (const t of all) pushAdjacent(groups, crossSourceKey(t), t);

  const byId = new Map(lines.map((t) => [t.id, t]));
  const keeperOf = new Map<Transaction, Transaction>();
  /** The sources each kept line already answers for, its own among them. */
  const takenBy = new Map<Transaction, Set<string>>();
  const taken = (t: Transaction): Set<string> => {
    let set = takenBy.get(t);
    if (set === undefined) takenBy.set(t, (set = new Set([importerOf(t)])));
    return set;
  };
  const root = (t: Transaction): Transaction => {
    let at = t;
    for (let next = keeperOf.get(at); next !== undefined; next = keeperOf.get(at)) at = next;
    return at;
  };
  for (const one of settled) {
    const keeper = byId.get(one.duplicateOf);
    if (keeper === undefined) continue;
    keeperOf.set(one.transaction, keeper);
    taken(keeper).add(importerOf(one.transaction));
  }

  const position = new Map(lines.map((t, index) => [t, index]));
  const pairs = new Map<Transaction, CrossPair>();
  for (const group of groups.values()) {
    const here = group.filter((t) => position.has(t)).sort((a, b) => a.date.localeCompare(b.date));
    if (here.length < 2) continue;

    const candidates: { first: Transaction; second: Transaction; gap: number; payee: number }[] = [];
    for (let i = 0; i < here.length; i += 1) {
      for (let j = i + 1; j < here.length; j += 1) {
        const a = here[i]!;
        const b = here[j]!;
        if (!near(a, b)) break;
        if (importerOf(a) === importerOf(b)) continue;
        const [first, second] = position.get(a)! < position.get(b)! ? [a, b] : [b, a];
        if (isAllowed(second)) continue;
        candidates.push({
          first,
          second,
          gap: Math.abs(daysBetween(a.date, b.date)),
          payee: samePayee(a, b) ? 0 : 1,
        });
      }
    }
    const told = `${here[0]!.particulars}${here[0]!.code}${here[0]!.reference}`.trim() !== "";
    candidates.sort(
      (a, b) =>
        // With nothing but an amount to go on, the payee says more than the day.
        (told ? 0 : a.payee - b.payee) ||
        a.gap - b.gap ||
        a.payee - b.payee ||
        position.get(a.second)! - position.get(b.second)! ||
        position.get(a.first)! - position.get(b.first)!,
    );

    const made: { first: Transaction; second: Transaction }[] = [];
    for (const { first, second } of candidates) {
      if (keeperOf.has(second)) continue;
      const keeper = root(first);
      if (keeper === second || (position.get(keeper) ?? 0) > position.get(second)!) continue;
      const has = taken(keeper);
      const brings = taken(second);
      if ([...brings].some((source) => has.has(source))) continue;
      for (const source of brings) has.add(source);
      keeperOf.set(second, keeper);
      made.push({ first, second });
    }

    for (const { first, second } of made) {
      const keeper = root(first);
      // A line nearby with no partner could be the real other half of this
      // pair, so which of them is the copy is not known.
      const rival = group.some((t) => {
        if (t === first || t === second) return false;
        if (!told && !samePayee(t, second)) return false;
        const source = importerOf(t);
        const other = source === importerOf(first) ? second : source === importerOf(second) ? first : null;
        if (other === null || !near(t, other)) return false;
        // With no reference, even a partnered pair beside this one is doubt:
        // nothing but the day says which goes with which.
        if (!told) return true;
        return !taken(root(t)).has(importerOf(other));
      });
      const covered = reaches(first, second.date) && reaches(second, first.date);
      const known = told || samePayee(first, second);
      pairs.set(second, {
        keeper,
        certain: known && covered && !rival,
        doubt: !known
          ? "there is no reference to check it against"
          : rival
            ? told
              ? "there is another like it within a few days that only one of them has, so they may be separate payments"
              : "there is no reference to check it against and more than one like it nearby"
            : "only one of them covers both dates, so they may be two payments",
      });
    }
  }
  return pairs;
}

/**
 * Classify a list of transactions.
 *
 * Order matters: the first occurrence of a repeated transaction is the one
 * kept. Pass existing transactions before newly imported ones so what is
 * already in the ledger wins and ids stay stable across imports.
 */
export function dedupe(
  transactions: readonly Transaction[],
  options: DedupeOptions = {},
): DedupeResult {
  // Compared without the separator: books kept on a server lose it, since
  // Postgres will not store that character in JSON, and every "Keep both"
  // saved there stopped matching after the next reload.
  const bare = (key: string): string => key.split(SEP).join("");
  const legitimate = new Set([...(options.legitimateDuplicates ?? [])].map(bare));
  const adjacentDays = options.adjacentDays ?? 1;

  const entries: DedupeEntry[] = [];
  const seenStrict = new Map<string, Transaction>();
  const seenLoose = new Map<string, Transaction>();
  const seenAdjacent = new Map<string, Transaction[]>();
  const isAllowed = (transaction: Transaction): boolean => legitimate.has(bare(dedupeKey(transaction)));

  // Lines set aside before, whose kept line is still here. Where it has gone,
  // nothing stands for the payment any more, so it may come in again.
  const present = new Set(transactions.map((t) => t.id));
  const before = options.setAside ?? [];
  const identical = (one: SetAsideLine): boolean => one.transaction.id === one.duplicateOf;
  const asideById = new Map(before.filter((one) => !identical(one)).map((one) => [one.transaction.id, one]));
  const standing = (one: SetAsideLine): boolean => {
    const seen = new Set<string>();
    for (let id = one.duplicateOf; !seen.has(id); ) {
      seen.add(id);
      if (present.has(id) && !asideById.has(id)) return true;
      const next = asideById.get(id);
      if (next === undefined) return false;
      id = next.duplicateOf;
    }
    return false;
  };
  const keeperId = (one: SetAsideLine): string => {
    let id = one.duplicateOf;
    for (let next = asideById.get(id); next !== undefined; next = asideById.get(id)) id = next.duplicateOf;
    return id;
  };
  const settled = before
    .filter((one) => (identical(one) || !options.held?.has(one.transaction.id)) && standing(one))
    .map((one) => ({ ...one, duplicateOf: keeperId(one) }));
  const settledById = new Map(settled.filter((one) => !identical(one)).map((one) => [one.transaction.id, one]));
  const setAside: SetAsideLine[] = [];

  // Decided before the pass begins: whether a pair is the only one of its
  // kind needs to see what comes after it as well as what came before.
  const firstOf = new Map<string, Transaction>();
  const spokenFor = new Set(settled.filter(identical).map((one) => `${importerOf(one.transaction)}${SEP}${one.transaction.id}`));
  for (const transaction of transactions) {
    if (settledById.has(transaction.id)) continue;
    const key = dedupeKey(transaction);
    const first = firstOf.get(key);
    if (first === undefined) {
      firstOf.set(key, transaction);
      continue;
    }
    // Two sources agreeing in every field: the second is a copy, and the first
    // has answered for it, so it cannot answer for another line as well.
    const mark = `${importerOf(transaction)}${SEP}${first.id}`;
    if (importerOf(transaction) === importerOf(first) || spokenFor.has(mark)) continue;
    spokenFor.add(mark);
    setAside.push({
      transaction,
      duplicateOf: first.id,
      reason: `Identical to an earlier row from ${describeSource(first)}.`,
    });
  }
  const crossPairs = pairSources([...firstOf.values()], [...settled, ...setAside], isAllowed);

  for (const transaction of transactions) {
    const strict = dedupeKey(transaction);
    const loose = looseKey(transaction);
    // Allowed past the checks that ask, never past the one that knows. "Keep
    // both" answers a question -- two parking charges a day apart are two --
    // and it once let the very same row through when the same export was
    // loaded again: identical in every field, occurrence included, is the
    // same line, whatever was said about its neighbour.
    const allowed = legitimate.has(bare(strict));

    const aside = settledById.get(transaction.id);
    if (aside !== undefined) {
      entries.push({ transaction, status: "duplicate", reason: aside.reason, duplicateOf: aside.duplicateOf });
      continue;
    }

    const strictMatch = seenStrict.get(strict);
    if (strictMatch) {
      entries.push({
        transaction,
        status: "duplicate",
        reason: `Identical to an earlier row from ${describeSource(strictMatch)}.`,
        duplicateOf: strictMatch.id,
      });
      continue;
    }
    if (!strictMatch) seenStrict.set(strict, transaction);

    // The same transaction arriving from a feed and from a downloaded file,
    // where there is nothing else it could be. First, because a pair this sure
    // also answers the questions below.
    const pair = crossPairs.get(transaction);
    const sources = pair === undefined ? "" : sourceReason(pair, transaction);
    if (pair !== undefined && pair.certain && options.held?.has(transaction.id) !== true) {
      entries.push({ transaction, status: "duplicate", reason: sources, duplicateOf: pair.keeper.id });
      setAside.push({ transaction, duplicateOf: pair.keeper.id, reason: sources });
      continue;
    }

    // Same transaction, different bank-assigned sequence numbers.
    const looseMatch = seenLoose.get(loose);
    if (looseMatch && !allowed) {
      entries.push({
        transaction,
        status: "review",
        reason:
          `Matches an earlier row from ${describeSource(looseMatch)} on date, amount and payee, ` +
          "but the serial or reference differs. Likely the same transaction exported twice.",
        duplicateOf: looseMatch.id,
      });
      continue;
    }
    if (!looseMatch) seenLoose.set(loose, transaction);

    // The same row twice in one file. The occurrence number keeps both, which
    // is right when they are real -- two keys cut on one day -- but a bank's
    // export can repeat a row, and keeping both without a word is the mirror
    // of dropping one without a word. So both are kept, and the second is
    // asked about.
    // Entries typed into a register are said one at a time by a person, so
    // two alike there are two on purpose and are not asked about. Nor are
    // Xero's: each row of its Account Transactions export is a transaction
    // Xero holds, so five alike are five purchases, never a bank repeating a
    // row -- and asking held them on a review that a reload could lose.
    if (
      transaction.occurrence > 1 &&
      !allowed &&
      !isRegisterEntry(transaction) &&
      transaction.source.importer !== "xero-bank"
    ) {
      const twin = [...seenStrict.values()].find(
        (candidate) =>
          candidate !== transaction &&
          candidate.source.file === transaction.source.file &&
          candidate.occurrence < transaction.occurrence &&
          dedupeKey({ ...candidate, occurrence: transaction.occurrence }) === strict,
      );
      if (twin) {
        entries.push({
          transaction,
          status: "review",
          reason:
            `The same as row ${twin.source.line} of this file in every field. ` +
            "Two can be real (two of the same purchase on one day), or the bank repeated a row: keep both, or remove one.",
          duplicateOf: twin.id,
        });
        continue;
      }
    }

    // And where there is something else it could be, or it is in the books
    // already. Kept until somebody says.
    if (pair !== undefined) {
      entries.push({ transaction, status: "review", reason: sources, duplicateOf: pair.keeper.id });
      continue;
    }

    // Feeds with no serial and no reference cannot distinguish a real repeat
    // from the same transaction dated differently by two exports.
    if (adjacentDays > 0 && transaction.serial === "" && transaction.reference === "") {
      const key = adjacencyKey(transaction);
      // Unless both came from the bank feed under different ids of the
      // bank's own. The feed names each transaction it sends, so two lines
      // with two ids are two transactions -- a coffee bought on Monday and
      // another on Tuesday -- and asking about them was a dozen questions on
      // every new set of books with nothing to decide.
      const feedId = (t: Transaction): string => String(t.extras?.["akahuId"] ?? "");
      const near = (seenAdjacent.get(key) ?? []).find(
        (candidate) =>
          candidate.date !== transaction.date &&
          Math.abs(daysBetween(candidate.date, transaction.date)) <= adjacentDays &&
          // Xero's account transactions are its reconciled ledger, not a feed:
          // one export of them holds no re-dated copy of its own line, and $12
          // of parking on each of nine days in it is nine days of parking.
          !(
            transaction.source.importer === "xero-bank" &&
            candidate.source.importer === "xero-bank" &&
            candidate.source.file === transaction.source.file
          ) &&
          !(feedId(candidate) !== "" && feedId(transaction) !== "" && feedId(candidate) !== feedId(transaction)),
      );

      pushAdjacent(seenAdjacent, key, transaction);

      if (near && !allowed) {
        const gap = Math.abs(daysBetween(near.date, transaction.date));
        entries.push({
          transaction,
          status: "review",
          reason:
            `Same amount and payee as a row dated ${near.date} from ${describeSource(near)}, ` +
            `${gap} day(s) apart. This feed has no serial to tell a genuine repeat from a ` +
            "re-dated export.",
          duplicateOf: near.id,
        });
        continue;
      }
    }

    entries.push({
      transaction,
      status: "unique",
      reason: allowed ? "Marked as a legitimate repeat." : "",
    });
  }

  const kept = entries
    .filter((entry) => entry.status !== "duplicate")
    .map((entry) => entry.transaction);

  return {
    kept,
    entries,
    setAside,
    stats: {
      total: entries.length,
      unique: entries.filter((entry) => entry.status === "unique").length,
      duplicate: entries.filter((entry) => entry.status === "duplicate").length,
      review: entries.filter((entry) => entry.status === "review").length,
    },
  };
}

function pushAdjacent(
  map: Map<string, Transaction[]>,
  key: string,
  transaction: Transaction,
): void {
  const list = map.get(key);
  if (list) list.push(transaction);
  else map.set(key, [transaction]);
}

/** What a match between two sources rests on, and what leaves it in doubt. */
function sourceReason(pair: CrossPair, transaction: Transaction): string {
  const { keeper } = pair;
  const told = `${transaction.particulars}${transaction.code}${transaction.reference}`.trim() !== "";
  const when =
    keeper.date === transaction.date ? "same day" : `dated ${keeper.date} there and ${transaction.date} here`;
  if (pair.certain) {
    return told
      ? `The same transaction as an earlier row from ${describeSource(keeper)}: ` +
          `same account, amount and reference, ${when}. A feed dates a transaction when ` +
          "it happened and a bank's own export when it processed."
      : `The same transaction as an earlier row from ${describeSource(keeper)}: ` +
          `same account, amount and payee, ${when}, and the only one of its kind in ` +
          "either source at the time.";
  }
  return (
    `Matches an earlier row from ${describeSource(keeper)} on ${told ? "amount and reference" : "amount"}, ${when}, ` +
    `but ${pair.doubt}. Could be the same transaction from both a feed and a file.`
  );
}

function describeSource(transaction: Transaction): string {
  return `${transaction.source.file}:${transaction.source.line}`;
}
