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
 * A long conversation cut down to its first turn's briefing (that turn's
 * first part; the first question is a part of its own after it) plus the most
 * recent turns, at most `keep` of them. The cut is made only where the person
 * spoke (never between a tool call and its result), and the briefing parts are
 * prepended onto that user turn so `user` / `model` roles always alternate
 * strictly (Gemini rejects consecutive `user` turns).
 */
export function trimConversation(contents: readonly ConversationTurn[], keep: number): ConversationTurn[] {
  if (contents.length <= keep + 1) return [...contents];
  const first = contents[0]!;
  for (let start = contents.length - keep; start < contents.length; start += 1) {
    const cut = contents[start]!;
    if (start > 0 && isPersonsTurn(cut)) {
      // The first turn's first part is the briefing; its other parts are the
      // first question, whose answer is cut away, so they go with it.
      const merged: ConversationTurn = {
        role: "user",
        parts: [...first.parts.slice(0, 1), ...cut.parts],
      };
      return [merged, ...contents.slice(start + 1)];
    }
  }
  // Nowhere to cut cleanly: keep the briefing plus a model turn so the next
  // user question still alternates user -> model -> user.
  const firstReply = contents[1];
  if (firstReply !== undefined && firstReply.role === "model" && !firstReply.parts.some((p) => typeof p === "object" && p !== null && "functionCall" in p)) {
    return [first, firstReply];
  }
  return [first, { role: "model", parts: [{ text: "Ready for your next question." }] }];
}
