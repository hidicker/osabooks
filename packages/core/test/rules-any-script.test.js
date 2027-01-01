import test from "node:test";
import assert from "node:assert/strict";
import { categoriseAll, keywordFor, keywordMatches, matchText, ruleForLine, ruleMatches, searchableText, searchBooks } from "../dist/index.js";

const line = (otherParty, extra = {}) => ({
  id: otherParty, account: "a", date: "2026-05-01", amount: -2300, otherParty, particulars: "", code: "", reference: "", otherPartyAccount: "", type: "", ...extra,
});

test("F67: a Korean keyword matches its own lines and no others", () => {
  const rule = { keyword: "김밥천국", code: "420" };
  assert.equal(matchText("김밥천국"), "김밥천국");
  assert.equal(ruleMatches(line("김밥천국 강남점"), rule), true);
  assert.equal(ruleMatches(line("COUNTDOWN"), rule), false);
  assert.equal(ruleMatches(line("김밥천국 123"), { ...rule, anyOrder: true }), true);
  assert.equal(keywordFor(line("김밥천국 강남 12345")), "김밥천국 강남");
  assert.equal(ruleForLine(line("김밥천국 강남 12345"), "420").keyword, "김밥천국 강남");
});

test("F67: macrons and accents make no difference either way", () => {
  assert.equal(ruleMatches(line("PONEKE CAFE"), { keyword: "Pōneke", code: "1" }), true);
  assert.equal(ruleMatches(line("Pōneke Café"), { keyword: "PONEKE CAFE", code: "1" }), true);
  assert.equal(ruleMatches(line("x", { particulars: "Ngāti" }), { where: { particulars: "NGATI" }, code: "1" }), true);
});

test("F67: a keyword with no letters or numbers matches nothing", () => {
  for (const anyOrder of [false, true]) assert.equal(keywordMatches("COUNTDOWN", "***", anyOrder), false);
  assert.equal(ruleMatches(line("COUNTDOWN"), { where: { otherParty: "--" }, code: "1" }), ruleMatches(line("COUNTDOWN"), { keyword: "--", code: "1" }));
  assert.equal(ruleMatches(line("COUNTDOWN"), { where: { otherParty: "!!" }, code: "1" }), false);
  assert.equal(categoriseAll([line("COUNTDOWN")], { version: 1, rules: [{ keyword: "***", code: "1" }] })[0].categorisation.code, null);
});

test("rules written before accents were folded go on matching the lines they were written for", () => {
  // The old folding made `NEKE CAFE` of "Pōneke Cafe", and `TE R NAKI` of "Te Rānaki".
  assert.equal(ruleMatches(line("Pōneke Cafe 88"), { keyword: "NEKE CAFE", anyOrder: true, code: "1" }), true);
  assert.equal(ruleMatches(line("Te Rānaki"), { keyword: "TE R NAKI", code: "1" }), true);
  assert.equal(searchableText("PLAIN *TEXT"), "PLAIN TEXT");
});

test("F82: Search finds accented names typed plainly, and a name with an amount", () => {
  const from = {
    contacts: [{ name: "Pōneke Cafe" }], invoices: [], journals: [],
    transactions: [line("Pōneke Cafe", { id: "one", amount: -23000 }), line("Pōneke Cafe", { id: "two", amount: -5000 })],
    money: (c) => String(c / 100),
  };
  assert.deepEqual(searchBooks("poneke", from).map((h) => h.id), ["Pōneke Cafe", "one", "two"]);
  assert.deepEqual(searchBooks("poneke 230", from).map((h) => h.id), ["one"]);
  assert.deepEqual(searchBooks("$230.00 poneke", from).map((h) => h.id), ["one"]);
});
