import assert from "node:assert/strict";
import test from "node:test";
import { balancesAsOf, trimConversation } from "../dist/index.js";

// Invented figures.
const journal = (date, debit, credit, amount) => ({
  transactionId: `t-${date}`,
  date,
  narration: "",
  source: "manual",
  taxBasis: "both",
  lines: [
    { accountCode: debit, accountName: debit, amount, taxType: "NONE" },
    { accountCode: credit, accountName: credit, amount: -amount, taxType: "NONE" },
  ],
});

test("balances at a day count what was posted on or before the opening balances only once", () => {
  const opening = { asAt: "2024-03-31", accounts: { "02-1234-0000001-00": 50000, 800: -50000 } };
  const journals = [
    // Already in the opening balances: history brought in from Xero.
    journal("2024-03-31", "02-1234-0000001-00", "800", 50000),
    journal("2024-05-01", "02-1234-0000001-00", "200", 10000),
    // After the day asked about.
    journal("2024-07-01", "02-1234-0000001-00", "200", 99900),
  ];
  const { balances, imbalance } = balancesAsOf(journals, opening, "2024-06-30");
  assert.equal(balances.get("02-1234-0000001-00"), 60000);
  assert.equal(balances.get("800"), -50000);
  assert.equal(balances.get("200"), -10000);
  assert.equal(imbalance, 0);
});

test("without opening balances, everything up to the day is counted", () => {
  const journals = [journal("2024-03-31", "090", "800", 50000), journal("2024-05-01", "090", "200", 10000)];
  const { balances } = balancesAsOf(journals, undefined, "2024-12-31");
  assert.equal(balances.get("090"), 60000);
});

// Gemini's turns: the briefing, then questions, tool calls and their results.
const ask = (text) => ({ role: "user", parts: [{ text }] });
const call = (name) => ({ role: "model", parts: [{ functionCall: { name, args: {} } }] });
const result = (name) => ({ role: "user", parts: [{ functionResponse: { name, response: {} } }] });
const answer = (text) => ({ role: "model", parts: [{ text }] });

test("a long conversation is cut only where the person asked something, with strict user/model alternation", () => {
  // As the panel sends it: the briefing, then the first question, as parts of their own.
  const contents = [{ role: "user", parts: [{ text: "briefing" }, { text: "User question: first" }] }, answer("a")];
  for (let i = 0; i < 6; i += 1) contents.push(ask(`q${i}`), call("get_profit_and_loss"), result("get_profit_and_loss"), call("search_transactions"), result("search_transactions"), answer(`a${i}`));
  assert.equal(contents.length, 38);
  const kept = trimConversation(contents, 20);
  assert.ok(kept.length <= 20);
  // First turn combines the briefing and the cut-point question so roles strictly alternate.
  assert.equal(kept[0].role, "user");
  // The briefing stays; the first question, whose answer is gone, does not.
  assert.deepEqual(kept[0].parts, [{ text: "briefing" }, { text: "q3" }]);
  for (let i = 1; i < kept.length; i += 1) {
    assert.notEqual(kept[i].role, kept[i - 1].role, `adjacent turns ${i - 1} and ${i} must alternate roles`);
    if (kept[i].parts.some((p) => "functionResponse" in p)) assert.ok(kept[i - 1].parts.some((p) => "functionCall" in p));
  }
});

test("a short conversation is left as it is", () => {
  const contents = [ask("briefing"), answer("a"), ask("q"), answer("b")];
  assert.deepEqual(trimConversation(contents, 20), contents);
});
