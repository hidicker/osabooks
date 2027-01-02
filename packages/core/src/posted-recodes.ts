import { accountEntityKey } from "./entities.js";
import type { Account } from "./chart.js";
import type { LedgerEntry, PostedPart } from "./posted-ledger.js";

/**
 * What a posted entry's account is now.
 *
 * A posted entry keeps the code its account had on the day and is never
 * altered (Principle P2). When that account is given another code, or merged
 * into another account, every report would look for the old code, find no such
 * account in the chart, and leave the entry's figures out of the profit and
 * loss. So the change is written down beside the entries, and applied wherever
 * they are read: the same lines, amounts, dates and tax, under the account as
 * it is now.
 *
 * Each says how far it reaches by journal number. A code given up can be given
 * to a new account later, and what is posted to that one is not the old one's.
 */
export interface PostedRecode {
  /** Entries numbered below this are the ones it speaks of. */
  before: number;
  /** Its place among them: later changes are read after earlier ones. */
  n: number;
  from: { code: string; name: string };
  to: { code: string; name: string };
  at: string;
  by?: string;
}

type Named = Pick<Account, "code" | "name">;
const trimmed = (a: Named): { code: string; name: string } => ({ code: a.code.trim(), name: a.name.trim() });

/**
 * Write down that what is posted to `from` is now `to`'s. The entries are left
 * as they are. Nothing is written where nothing is posted to it.
 */
export function recodePosted(posted: PostedPart, from: Named, to: Named, meta: { at: string; by?: string }): PostedPart {
  const was = trimmed(from);
  const now = trimmed(to);
  // An account is known by its code, and by its name only where it has none.
  if (accountEntityKey(was) === accountEntityKey(now)) return posted;
  if (!entriesNow(posted).some((e) => e.lines.some((l) => isOn(l, was)))) return posted;
  const n = Object.values(posted.recodes ?? {}).reduce((most, r) => Math.max(most, r.n), 0) + 1;
  const recode: PostedRecode = { before: posted.nextSeq, n, from: was, to: now, at: meta.at, ...(meta.by !== undefined ? { by: meta.by } : {}) };
  return { ...posted, recodes: { ...posted.recodes, [`rc_${n}_${was.code || "name"}`]: recode } };
}

function isOn(line: { accountCode: string; accountName: string }, account: { code: string; name: string }): boolean {
  const code = line.accountCode.trim();
  return account.code !== "" ? code === account.code : code === "" && line.accountName.trim() === account.name;
}

const read = new WeakMap<PostedPart, LedgerEntry[]>();

/** Every posted entry, with its accounts as they are now. Read only: what is stored is `posted.entries`. */
export function entriesNow(posted: PostedPart): LedgerEntry[] {
  const recodes = Object.values(posted.recodes ?? {}).sort((a, b) => a.n - b.n || a.at.localeCompare(b.at));
  if (recodes.length === 0) return Object.values(posted.entries);
  const held = read.get(posted);
  if (held !== undefined) return held;
  const out = Object.values(posted.entries).map((entry) => entryNow(entry, recodes));
  read.set(posted, out);
  return out;
}

function entryNow(entry: LedgerEntry, recodes: readonly PostedRecode[]): LedgerEntry {
  let { lines, sourceRef } = entry;
  for (const { before, from, to } of recodes) {
    if (entry.seq >= before) continue;
    if (lines.some((l) => isOn(l, from))) {
      lines = lines.map((l) => (isOn(l, from) ? { ...l, accountCode: to.code, accountName: to.name } : l));
    }
    // Depreciation is named for the account it is charged to, and is looked
    // for under that name: left on the old code, it would be posted again.
    const [kind, code, ...rest] = sourceRef.split(":");
    if (kind === "depreciation" && from.code !== "" && code === from.code) sourceRef = [kind, to.code, ...rest].join(":");
  }
  return lines === entry.lines && sourceRef === entry.sourceRef ? entry : { ...entry, lines, sourceRef };
}
