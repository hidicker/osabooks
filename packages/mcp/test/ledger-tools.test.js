import test from "node:test";
import assert from "node:assert/strict";
import { taxWithin } from "@nzosa/core";
import { handle } from "../dist/protocol.js";
import { BookShelf } from "../dist/load.js";
import { PartsSource } from "../dist/source.js";

/** The ledger tools keep to one entity, to what still stands, and to the books' own country. */
function call(context, name, args = {}) {
  const response = handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, context);
  const result = response.result;
  if (result.isError) throw new Error(result.content[0].text);
  return JSON.parse(result.content[0].text);
}

function context(parts, extra = {}) {
  return { shelf: new BookShelf(new PartsSource(parts, "Test books")), allowed: undefined, maxRows: 200, ...extra };
}

const line = (accountCode, amount, entityId, more = {}) => ({ accountCode, accountName: accountCode, accountType: "other", entityId, amount, taxType: "NONE", description: "", ...more });

/** Two companies, each with a director's loan, a journal, an opening balance and a claim bill. */
function twoCompanies() {
  const journal = (id, suffix, amount, more = {}) => ({
    id, date: "2026-05-02", narration: `Paid by director ${suffix}`,
    lines: [
      { code: `Subscriptions - 485${suffix}`, amount, gst: "INPUT2" },
      { code: `Loan from Director - 910${suffix}`, amount: -amount },
    ],
    ...more,
  });
  const entry = (id, seq, ref, suffix, entity, amount) => ({
    id, seq, date: "2026-05-02", source: "manual", sourceRef: ref, narration: "", taxBasis: "both", postedAt: "2026-05-02T00:00:00Z",
    lines: [
      line(`485${suffix}`, amount - Math.round((amount * 3) / 23), entity, { taxType: "INPUT2", taxBase: -amount }),
      line("820", Math.round((amount * 3) / 23), entity, { taxType: "INPUT2" }),
      line(`910${suffix}`, -amount, entity),
    ],
  });
  const bill = (number, entityId) => ({ number, kind: "purchase", status: "Approved", issued: "2026-05-03", due: "2026-05-03", contact: "A", reference: "", total: 1000, tax: 0, claim: true, entityId, lines: [] });
  return {
    entities: {
      entities: [
        { id: "a", name: "A Ltd", kind: "business", gstRegistered: true },
        { id: "b", name: "B Ltd", kind: "business", gstRegistered: true, gstFrequency: 6 },
      ],
      accounts: { "485AA": "a", "910AA": "a", "485BB": "b", "910BB": "b" },
      banks: {},
    },
    chart: [
      { code: "485AA", name: "Subscriptions", type: "Expense" },
      { code: "910AA", name: "Loan from Director", type: "Non-current Liability" },
      { code: "485BB", name: "Subscriptions", type: "Expense" },
      { code: "910BB", name: "Loan from Director", type: "Non-current Liability" },
      { code: "820", name: "GST", type: "Current Liability" },
    ],
    decisions: {
      openingBalances: { asAt: "2026-04-01", accounts: { "910AA": -1000, "910BB": -7000 } },
      manualJournals: [journal("JA", "AA", 2300), journal("JB", "BB", 4600)],
    },
    invoices: [bill("CA", "a"), bill("CB", "b")],
    posted: {
      version: 1, nextSeq: 3, migratedAt: "2026-04-01", reversals: {},
      entries: { ea: entry("ea", 1, "manual:JA", "AA", "a", 2300), eb: entry("eb", 2, "manual:JB", "BB", "b", 4600) },
    },
  };
}

test("each ledger tool answers for the one entity asked about", () => {
  const ctx = context(twoCompanies());
  assert.deepEqual(call(ctx, "search_manual_journals", { entity: "a" }).rows.map((r) => r.id), ["JA"]);
  const claims = call(ctx, "get_director_expense_claims", { entity: "a" });
  assert.equal(claims.summary.total, "23.00");
  assert.equal(claims.summary.gstClaimed, "3.00");
  assert.equal(claims.summary.expenseClaimBills, 1);
  assert.deepEqual(claims.summary.openingBalanceOwed.map((o) => o.owed), ["10.00"]);
  assert.deepEqual(claims.claimAccounts.map((a) => a.accountCode), ["910AA"]);
  const balances = call(ctx, "get_account_balances", { entity: "a" }).balances;
  assert.equal(balances.some((b) => b.accountCode.endsWith("BB")), false);
  assert.equal(balances.find((b) => b.accountCode === "910AA").balance, "-33.00");
  const range = { from: "2026-04-01", to: "2027-03-31" };
  assert.equal(call(ctx, "get_profit_and_loss", { entity: "b", ...range }).totalExpenses, "40.00");
  const gst = call(ctx, "get_gst_summary", { entity: "b", ...range });
  assert.equal(gst.periodMonths, 6);
  assert.equal(gst.periods[0].gstOnPurchases, "6.00");
  assert.throws(() => call(ctx, "search_manual_journals"), /Say which entity/);
});

test("a connection limited to one entity learns nothing of another", () => {
  const ctx = context(twoCompanies(), { allowed: new Set(["a"]) });
  for (const name of ["search_manual_journals", "get_director_expense_claims", "get_account_balances", "get_profit_and_loss", "get_gst_summary"]) {
    const said = JSON.stringify(call(ctx, name));
    assert.doesNotMatch(said, /JB|485BB|910BB|director BB/, name);
  }
  const held = call(ctx, "list_entities");
  assert.equal(held.manualJournals, 1);
  assert.equal(held.postedEntries, 1);
  const none = context(twoCompanies(), { allowed: new Set(["gone"]) });
  assert.throws(() => call(none, "get_account_balances"), /may not show any entity/);
});

test("a journal across two entities shows only the asked entity's lines", () => {
  const parts = twoCompanies();
  parts.decisions.manualJournals = [
    { id: "JX", date: "2026-05-02", narration: "Shared", lines: [
      { code: "Subscriptions - 485AA", amount: 500, description: "ours" },
      { code: "Loan from Director - 910BB", amount: -500, description: "theirs" },
    ] },
    { id: "JN", date: "2026-05-02", narration: "Nobody's", lines: [{ code: "Odd - 999", amount: 1 }, { code: "Odd - 998", amount: -1 }] },
  ];
  const found = call(context(parts), "search_manual_journals", { entity: "a" });
  assert.deepEqual(found.rows[0].lines.map((l) => l.accountCode), ["485AA"]);
  assert.equal(found.rows[0].linesOfOtherEntities, 1);
  assert.match(found.notes.join(" "), /1 journal\(s\) use only accounts that no entity has been given/);
  assert.doesNotMatch(JSON.stringify(found), /theirs/);
});

test("a posted line stays with the entity it was posted for when its account moves", () => {
  const parts = twoCompanies();
  parts.entities.accounts["485BB"] = "a";
  const range = { from: "2026-04-01", to: "2027-03-31" };
  assert.equal(call(context(parts), "get_profit_and_loss", { entity: "a", ...range }).totalExpenses, "20.00");
  assert.equal(call(context(parts), "get_profit_and_loss", { entity: "b", ...range }).totalExpenses, "40.00");
});

test("a journal whose posting was reversed is not called posted, and one posted again is", () => {
  const parts = twoCompanies();
  const mirror = (id, seq, of) => ({ ...of, id, seq, reversesId: of.id, lines: of.lines.map((l) => ({ ...l, amount: -l.amount })) });
  const { ea, eb } = parts.posted.entries;
  parts.posted.entries = {
    ea, eb, ra: mirror("ent_3_rev_1", 3, ea), rb: mirror("ent_4_rev_2", 4, eb), eb2: { ...eb, id: "eb2", seq: 5 },
  };
  parts.posted.reversals = { ea: "ent_3_rev_1", eb: "ent_4_rev_2" };
  const ctx = context(parts);
  const a = call(ctx, "search_manual_journals", { entity: "a" }).rows[0];
  assert.match(a.status, /^reversed/);
  assert.equal(a.postedEntry, undefined);
  const b = call(ctx, "search_manual_journals", { entity: "b" }).rows[0];
  assert.equal(b.status, "posted");
  assert.equal(b.postedEntry.seq, 5);
  const claims = call(ctx, "get_director_expense_claims", { entity: "a" }).summary;
  assert.deepEqual([claims.claims, claims.reversedClaims, claims.total], [0, 1, "0.00"]);
});

test("a claim cancelled by a reversing journal is owed no longer, until that reversal is undone", () => {
  const parts = twoCompanies();
  const [ja] = parts.decisions.manualJournals;
  const undo = (id, of) => ({ id, date: "2026-06-02", narration: `Reversal: ${of.narration}`, reverses: of.id, lines: of.lines.map((l) => ({ ...l, amount: -l.amount })) });
  const k = undo("K", ja);
  const summary = (...extra) => {
    parts.decisions.manualJournals = [ja, ...extra];
    return call(context(parts), "get_director_expense_claims", { entity: "a", to: "2026-05-31", includeDeleted: true });
  };
  const gone = summary(k);
  assert.deepEqual([gone.summary.claims, gone.summary.reversedClaims, gone.summary.total], [0, 1, "0.00"]);
  assert.equal(gone.rows[0].status, "reversed by another journal");
  assert.equal(gone.rows[0].reversedBy, "K");
  // The reversal deleted, or itself reversed: the claim stands again, once.
  assert.equal(summary({ ...k, deleted: { at: "2026-06-03", by: "x" } }).summary.total, "23.00");
  parts.decisions.manualJournals = [ja, k, undo("M", k)];
  const back = call(context(parts), "get_director_expense_claims", { entity: "a" }).summary;
  assert.deepEqual([back.claims, back.total], [1, "23.00"]);
});

/** One company in a country, with a 110.00 purchase paid by its owner. */
function abroad(country, entity = {}) {
  return {
    entities: { entities: [{ id: "co", name: "Co", kind: "business", gstRegistered: true, ...entity }], accounts: {}, banks: {} },
    chart: [
      { code: "485", name: "Subscriptions", type: "Expense" },
      { code: "820", name: "GST", type: "Current Liability" },
      { code: "880", name: "Owner's loan", type: "Current Liability" },
    ],
    decisions: {
      jurisdiction: country,
      manualJournals: [{ id: "J", date: "2026-07-02", narration: "Tool", lines: [
        { code: "Subscriptions - 485", amount: 11000, gst: "INPUT2" }, { code: "Owner's loan - 880", amount: -11000 },
      ] }],
    },
    posted: { version: 1, nextSeq: 2, migratedAt: "2026-07-01", reversals: {}, entries: {
      e: { id: "e", seq: 1, date: "2026-07-02", source: "manual", sourceRef: "manual:J", narration: "Tool", taxBasis: "both", postedAt: "", lines: [
        line("485", 10000, "co", { taxType: "INPUT2", taxBase: -11000 }), line("820", 1000, "co", { taxType: "INPUT2" }), line("880", -11000, "co"),
      ] },
    } },
  };
}

test("Australian books use 10%, a 30 June year and quarters, and leave the rate as it was", () => {
  const ctx = context(abroad("au"), { now: () => "2026-08-15T00:00:00Z" });
  const claims = call(ctx, "get_director_expense_claims");
  assert.equal(claims.summary.gstClaimed, "10.00");
  assert.equal(claims.rows[0].lines[0].gstAmount, "10.00");
  assert.deepEqual(call(ctx, "get_profit_and_loss").period, { from: "2026-07-01", to: "2027-06-30" });
  const gst = call(ctx, "get_gst_summary");
  assert.equal(gst.periodMonths, 3);
  assert.deepEqual([gst.periods[0].from, gst.periods[0].to], ["2026-07-01", "2026-09-30"]);
  assert.equal(gst.periods[0].gstOnPurchases, "10.00");
  // One server answers for many books: the next ones are still New Zealand's.
  assert.equal(taxWithin(2300), 300);
  assert.throws(() => call(ctx, "get_gst_summary", { from: "2027-01-01", to: "2026-01-01" }), /from is after to/);
  assert.equal(taxWithin(2300), 300);
});

test("United States books have a calendar year and no GST", () => {
  const ctx = context(abroad("us"), { now: () => "2026-08-15T00:00:00Z" });
  assert.deepEqual(call(ctx, "get_profit_and_loss").period, { from: "2026-01-01", to: "2026-12-31" });
  assert.equal(call(ctx, "get_director_expense_claims").summary.gstClaimed, "0.00");
  const gst = call(ctx, "get_gst_summary");
  assert.deepEqual([gst.gstRegistered, gst.periods], [false, []]);
  assert.match(gst.notes[0], /no national sales tax/);
});

test("New Zealand's year turns over on its own 1 April, and an unregistered entity has no return", () => {
  // Noon on 31 March by UTC is already 1 April in Auckland.
  const ctx = context(abroad(undefined, { gstRegistered: false }), { now: () => "2027-03-31T12:00:00Z" });
  assert.deepEqual(call(ctx, "get_profit_and_loss").period, { from: "2027-04-01", to: "2028-03-31" });
  assert.match(call(ctx, "get_gst_summary").notes[0], /not registered for GST/);
});

test("the accounts owed to an owner or director are found by their words, or by what the chart says", () => {
  const found = (name, type = "Current Liability", more = {}) => {
    const parts = abroad("nz");
    parts.chart[2] = { code: "880", name, type, ...more };
    return call(context(parts), "get_director_expense_claims").claimAccounts.length === 1;
  };
  for (const name of ["Loan from Director", "Loan from owner", "Owner's loan", "Owner’s loan", "Directors' loan", "Director's current account", "Shareholder Current Account", "Advances from shareholders", "Unpaid Expense Claims", "Partner loan"]) {
    assert.equal(found(name), true, name);
  }
  for (const name of ["Bank loan", "Owner drawings", "Owner Funds Introduced", "Loan to director", "Beneficiary current account"]) {
    assert.equal(found(name), false, name);
  }
  assert.equal(found("Director loan", "Current Asset"), false);
  assert.equal(found("Hamish", "Current Liability", { detailType: "shareholder_current" }), true);
  assert.equal(found("Owner's loan", "Current Liability", { shareholderCurrentAccount: false }), false);
});

test("GST on a sale in a journal is not counted as claimed", () => {
  const parts = abroad("nz");
  parts.decisions.manualJournals[0].lines = [{ code: "Sales - 200", amount: -2300, gst: "OUTPUT2" }, { code: "Owner's loan - 880", amount: 2300 }];
  const row = call(context(parts), "search_manual_journals").rows[0];
  assert.equal(row.gstClaimed, "0.00");
  assert.equal(row.lines[0].gstAmount, "3.00");
});

test("director claims are what each journal owes the person, and cash lent is no claim", () => {
  const parts = twoCompanies();
  parts.chart.push({ code: "477AA", name: "Salaries", type: "Expense" }, { code: "825AA", name: "PAYE", type: "Current Liability" }, { code: "090AA", name: "Cheque", type: "Bank" });
  Object.assign(parts.entities.accounts, { "477AA": "a", "825AA": "a", "090AA": "a" });
  parts.decisions.manualJournals.push(
    { id: "PAY", date: "2026-06-02", narration: "Salary", lines: [{ code: "Salaries - 477AA", amount: 9000 }, { code: "PAYE - 825AA", amount: -3000 }, { code: "Loan from Director - 910AA", amount: -6000 }] },
    { id: "CASH", date: "2026-06-03", narration: "Lent", lines: [{ code: "Cheque - 090AA", amount: 50000 }, { code: "Loan from Director - 910AA", amount: -50000 }] },
  );
  const said = call(context(parts), "get_director_expense_claims", { entity: "a" });
  assert.deepEqual([said.summary.claims, said.summary.total], [2, "83.00"]);
  assert.deepEqual(said.summary.byAccount.map((a) => [a.accountCode, a.total]), [["477AA", "60.00"], ["485AA", "23.00"]]);
  assert.deepEqual(said.rows.map((r) => [r.id, r.owed]), [["PAY", "60.00"], ["JA", "23.00"]]);
});

test("balances start income and expenses again each year, and still balance", () => {
  const parts = twoCompanies();
  const { ea } = parts.posted.entries;
  parts.posted.entries.later = { ...ea, id: "later", seq: 3, date: "2027-05-02" };
  const at = (asAt) => call(context(parts), "get_account_balances", { entity: "a", ...(asAt ? { asAt } : {}) });
  const of = (said, code) => said.balances.find((b) => b.accountCode === code)?.balance;
  const now = at();
  assert.equal(now.incomeAndExpensesFrom, "2027-04-01");
  assert.deepEqual([of(now, "485AA"), of(now, ""), of(now, "910AA")], ["20.00", "20.00", "-56.00"]);
  const then = at("2027-03-31");
  assert.deepEqual([of(then, "485AA"), of(then, "")], ["20.00", undefined]);
});

test("balances follow an account given another code since", () => {
  const parts = twoCompanies();
  parts.posted.nextSeq = 9;
  parts.posted.recodes = { rc_1: { before: 9, n: 1, from: { code: "485AA", name: "Subscriptions" }, to: { code: "486AA", name: "Software" }, at: "2026-07-01" } };
  parts.chart.push({ code: "486AA", name: "Software", type: "Expense" });
  parts.entities.accounts["486AA"] = "a";
  const codes = call(context(parts), "get_account_balances", { entity: "a" }).balances.map((b) => b.accountCode);
  assert.ok(codes.includes("486AA") && !codes.includes("485AA"));
});
