import type { OpeningBalances } from "./balance-sheet.js";
import type { IsoDate } from "./dates.js";
import type { Cents } from "./money.js";
import type { PostedJournal } from "./posting.js";
import { trialBalance } from "./posting.js";

/**
 * Each account's balance at a day, debit positive: the opening balances, then
 * what was posted after them up to that day. What was posted on or before the
 * opening balances' day is already in them, so it is not counted again, as
 * the app's own balances do.
 */
export function balancesAsOf(
  journals: readonly PostedJournal[],
  opening: OpeningBalances | undefined,
  asOf: IsoDate,
): { balances: Map<string, Cents>; imbalance: Cents } {
  const balances = new Map<string, Cents>();
  const add = (code: string, amount: Cents): void => {
    const key = code.trim();
    if (key === "") return;
    balances.set(key, ((balances.get(key) ?? 0) + amount) as Cents);
  };
  if (opening !== undefined) for (const [code, amount] of Object.entries(opening.accounts)) add(code, amount);
  const after = journals.filter((j) => j.date <= asOf && (opening === undefined || j.date > opening.asAt));
  const tb = trialBalance(after);
  for (const row of tb.rows) add(row.accountCode, row.balance);
  return { balances, imbalance: tb.imbalance };
}

/** A turn of a conversation in Gemini's shape: who spoke, and what. */
export interface ConversationTurn {
  role: string;
  parts: unknown[];
}

/** Whether a turn is a person's own words, rather than tool results. */
function isPersonsTurn(turn: ConversationTurn): boolean {
  return turn.role === "user" && turn.parts.some((p) => typeof p === "object" && p !== null && "text" in p);
}

/**
 * A long conversation cut down to its first turn (the briefing and first
 * question) and the most recent ones, at most `keep` of them. The cut is made
 * only where the person spoke, never between a tool call and its result:
 * Gemini refuses a result whose call is gone, or a call left without its
 * result.
 */
export function trimConversation(contents: readonly ConversationTurn[], keep: number): ConversationTurn[] {
  if (contents.length <= keep + 1) return [...contents];
  for (let start = contents.length - keep; start < contents.length; start += 1) {
    if (start > 0 && isPersonsTurn(contents[start]!)) return [contents[0]!, ...contents.slice(start)];
  }
  // Nowhere to cut cleanly: keep only the briefing.
  return [contents[0]!];
}
