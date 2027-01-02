import assert from "node:assert/strict";
import test from "node:test";
import {
  activeEntries, cashBasisFromPosted, commitEntries, depreciationWithCatchUps, emptyPostedPart, entriesForSource, entriesMatchDrafts, entriesNow,
  gstReturnFromPosted, postedPartToJournals, recodePosted, reverseEntries,
} from "../dist/index.js";

// F106: an account given another code left what was posted to it on the old
// one, and every report dropped it. Invented figures.
const at = { at: "2026-06-01T00:00:00Z" };
const line = (accountCode, amount, accountName = accountCode, over = {}) => ({ accountCode, accountName, accountType: "expense", entityId: "", amount, taxType: "NONE", description: "", ...over });
const draft = (ref, lines, over = {}) => ({ date: "2026-05-01", narration: "x", source: "manual", sourceRef: ref, taxBasis: "both", lines, ...over });
const post = (posted, ...drafts) => commitEntries(posted, drafts, { postedAt: at.at }).posted;
const books = (...drafts) => post({ ...emptyPostedPart(), migratedAt: at.at }, ...drafts);
const sums = (posted) => {
  const out = {};
  for (const j of postedPartToJournals(posted)) for (const l of j.lines) out[l.accountCode] = (out[l.accountCode] ?? 0) + l.amount;
  return out;
};
const A = (code, name = code) => ({ code, name });

test("what is posted follows its account to a new code, and no posted entry changes", () => {
  const was = books(draft("manual:1", [line("416", 500, "Depreciation"), line("100", -500)]));
  const before = structuredClone(was);
  const now = recodePosted(was, A("416", "Depreciation"), A("417", "Wear"), { ...at, by: "Ana" });
  assert.deepEqual(was, before);
  assert.equal(now.entries, was.entries);
  assert.deepEqual(sums(now), { 417: 500, 100: -500 });
  assert.equal(activeEntries(now)[0].lines[0].accountName, "Wear");
  assert.deepEqual(cashBasisFromPosted(now, { assignments: new Map() }).journals[0].lines.map((l) => l.accountCode), ["417", "100"]);
  // Saved and read back, it says the same.
  assert.deepEqual(sums(JSON.parse(JSON.stringify(now))), sums(now));
});

test("a new account at the old code keeps what is posted to it", () => {
  const moved = recodePosted(books(draft("manual:1", [line("416", 500), line("100", -500)])), A("416"), A("417"), at);
  const now = post(moved, draft("manual:2", [line("416", 70), line("100", -70)]));
  assert.deepEqual(sums(now), { 417: 500, 416: 70, 100: -570 });
  // Given a third code, each goes its own way.
  assert.deepEqual(sums(recodePosted(now, A("416"), A("418"), at)), { 417: 500, 418: 70, 100: -570 });
});

test("changed twice, changed back, and merged", () => {
  const was = books(draft("manual:1", [line("416", 500), line("430", 20), line("100", -520)]));
  const twice = recodePosted(recodePosted(was, A("416"), A("417"), at), A("417"), A("418"), at);
  assert.deepEqual(sums(twice), { 418: 500, 430: 20, 100: -520 });
  assert.deepEqual(sums(recodePosted(twice, A("418"), A("416"), at)), sums(was));
  assert.deepEqual(sums(recodePosted(was, A("416"), A("430"), at)), { 430: 520, 100: -520 });
});

test("nothing is written for a new name alone, or an account nothing is posted to", () => {
  const was = books(draft("manual:1", [line("416", 5), line("100", -5)]));
  assert.equal(recodePosted(was, A("416", "Old"), A("416", "New"), at), was);
  assert.equal(recodePosted(was, A("999"), A("998"), at), was);
});

test("an account with no code is known by its name", () => {
  const was = books(draft("manual:1", [line("", 5, "Till"), line("", -5, "Jar")]));
  assert.deepEqual(sums(recodePosted(was, A("", "Till"), A("101", "Till"), at)), { 101: 5, "": -5 });
});

test("a reversal after the change cancels what it reverses", () => {
  const moved = recodePosted(books(draft("manual:1", [line("416", 500), line("100", -500)])), A("416"), A("417"), at);
  const id = Object.keys(moved.entries)[0];
  const undone = reverseEntries(moved, [id], { postedAt: at.at, reversalDate: "2026-06-30", reason: "test" });
  assert.deepEqual(undone.reversals[0].lines.map((l) => l.accountCode), ["417", "100"]);
  assert.deepEqual(sums(undone.posted), { 417: 0, 100: 0 });
  assert.ok(undone.posted.recodes, "later postings keep the record of the change");
});

test("posting the same record again after the change adds nothing", () => {
  const moved = recodePosted(books(draft("tx:1", [line("469", 500), line("100", -500)])), A("469"), A("470"), at);
  assert.equal(entriesMatchDrafts(entriesForSource(moved, "tx:1"), [draft("tx:1", [line("470", 500), line("100", -500)])]), true);
});

test("depreciation already posted is not posted again under the account's new code", () => {
  const journal = (code) => ({ transactionId: `depreciation:${code}:2026-03-31`, date: "2026-03-31", narration: "Depreciation — Van", source: "depreciation", taxBasis: "both", lines: [line(code, 900), line("741", -900)] });
  const { transactionId, ...rest } = journal("416");
  const moved = recodePosted(books({ ...rest, sourceRef: transactionId }), A("416"), A("417"), at);
  assert.deepEqual(entriesForSource(moved, "depreciation:417:2026-03-31").length, 1);
  const due = depreciationWithCatchUps([journal("417")], moved, { asAt: "2026-06-01", yearEndOf: () => "2026-03-31" });
  assert.deepEqual(due.map((j) => j.transactionId), ["depreciation:417:2026-03-31"], "its own journal only, and no top-up");
  assert.equal(Object.values(moved.entries)[0].sourceRef, "depreciation:416:2026-03-31", "the entry itself is as it was");
});

test("a GST return is the same before and after", () => {
  const was = books(draft("tx:1", [line("200", -1000, "Sales", { taxType: "OUTPUT2", taxBase: 1150 }), line("820", -150), line("100", 1150)]));
  const period = { from: "2026-04-01", to: "2026-05-31" };
  const boxes = (p) => gstReturnFromPosted(p, period, { basis: "payments" }).boxes;
  assert.deepEqual(boxes(recodePosted(was, A("200"), A("201"), at)), boxes(was));
  assert.equal(entriesNow(was).length, 1);
});
