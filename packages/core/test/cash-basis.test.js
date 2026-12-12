import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyPostedPart,
  commitEntries,
  reverseEntries,
  cashBasisFromPosted,
  prorateCents,
  accrualProfitAndLoss,
  computeBalanceSheet,
} from "../dist/index.js";

const COMMIT_META = { postedAt: "2026-05-01T00:00:00Z", postedBy: "test" };
const commit = (posted, drafts) => commitEntries(posted, drafts, COMMIT_META).posted;

function makeChart() {
  return [
    { code: "200", name: "Sales", type: "Revenue", taxCode: "15% GST on Income" },
    { code: "205", name: "Discounts Given", type: "Revenue", taxCode: "15% GST on Income" },
    { code: "210", name: "Consulting Income", type: "Revenue", taxCode: "15% GST on Income" },
    { code: "400", name: "Advertising", type: "Expense", taxCode: "15% GST on Expenses" },
    { code: "485", name: "Subscriptions", type: "Expense", taxCode: "15% GST on Expenses" },
    { code: "610", name: "Accounts Receivable", type: "Accounts Receivable", taxCode: "No GST" },
    { code: "800", name: "Accounts Payable", type: "Accounts Payable", taxCode: "No GST" },
    { code: "820", name: "GST", type: "GST", taxCode: "No GST" },
    { code: "835", name: "Customer Deposits", type: "Current Liability", taxCode: "No GST" },
  ];
}

function assertAllBalanced(journals) {
  for (const j of journals) {
    const sum = j.lines.reduce((s, l) => s + l.amount, 0);
    assert.equal(sum, 0, `Journal ${j.transactionId} (${j.date}) imbalanced by ${sum} cents`);
  }
}

function toAccrualJournals(postedJournals) {
  return postedJournals.map((j, idx) => ({
    id: j.transactionId,
    date: j.date,
    narration: j.narration,
    postedDate: j.date,
    postedBy: "cash-basis",
    lines: j.lines.map((l, n) => ({
      accountCode: l.accountCode,
      accountName: l.accountName,
      description: l.description,
      amount: l.amount,
      ...(l.taxBase !== undefined ? { taxBase: l.taxBase } : {}),
      line: idx * 100 + n,
    })),
  }));
}

test("prorateCents absorbs 1c rounding remainders deterministically and sums exactly", () => {
  const weights = [-3333, -3333, -3334]; // sums to -10000 ($100.00)
  const half = prorateCents(weights, -5000);
  assert.equal(half.reduce((s, v) => s + v, 0), -5000);
  assert.deepEqual(half, [-1667, -1666, -1667]);

  const third = prorateCents(weights, -3333);
  assert.equal(third.reduce((s, v) => s + v, 0), -3333);
});

test("cross-year sales invoice + part-payment recognises cash only on payment date and balances BS", () => {
  let posted = emptyPostedPart();
  posted = commit(posted, [
    {
      date: "2026-03-25",
      narration: "INV-100",
      source: "invoice",
      sourceRef: "doc:sales:INV-100",
      document: "sales:INV-100",
      taxBasis: "invoice",
      lines: [
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: 115000, taxType: "NONE", description: "INV-100" },
        { accountCode: "200", accountName: "Sales", accountType: "revenue", entityId: "", amount: -100000, taxType: "OUTPUT2", taxBase: 115000, description: "Course" },
        { accountCode: "820", accountName: "GST", accountType: "gst", entityId: "", amount: -15000, taxType: "OUTPUT2", description: "GST" },
      ],
    },
    {
      date: "2026-04-10",
      narration: "Part payment INV-100",
      source: "bank",
      sourceRef: "tx:pay1",
      taxBasis: "payments",
      lines: [
        { accountCode: "bank-1", accountName: "Main Bank", accountType: "bank", entityId: "", amount: 57500, taxType: "NONE", description: "Customer part pay" },
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: -57500, taxType: "NONE", description: "INV-100" },
      ],
    },
  ]);

  const res = cashBasisFromPosted(posted, {
    assignments: new Map([["pay1", "sales:INV-100"]]),
  });
  assertAllBalanced(res.journals);
  assert.equal(res.excludedAccrualCount, 1);
  assert.equal(res.proratedSettlementCount, 1);
  assert.equal(res.unmatched.length, 0);

  const sectionOf = (c) => (c.startsWith("2") ? "income" : c.startsWith("4") ? "expense" : null);
  const labelOf = (l) => `${l.accountCode} - ${l.accountName}`;
  const aj = toAccrualJournals(res.journals);

  // FY2026 (ended 2026-03-31): $0 cash sales, $0 AR
  const pl26 = accrualProfitAndLoss(aj, { period: { from: "2025-04-01", to: "2026-03-31" }, sectionOf, includeGst: false, labelOf });
  assert.equal(pl26.totalIncome, 0);

  // FY2027 (starts 2026-04-01): $500.00 cash sales
  const pl27 = accrualProfitAndLoss(aj, { period: { from: "2026-04-01", to: "2027-03-31" }, sectionOf, includeGst: false, labelOf });
  assert.equal(pl27.totalIncome, 50000);

  // Cash Balance Sheet as at 2026-04-30: Bank $575, GST Liability $75, Equity $500, AR $0, imbalance $0
  const bs = computeBalanceSheet({
    asAt: "2026-04-30",
    journals: res.journals,
    chart: makeChart(),
    currentYearFrom: "2026-04-01",
    bankAccounts: [{ id: "bank-1", name: "Main Bank" }],
  });
  assert.equal(bs.imbalance, 0);
  assert.equal(bs.totalAssets, 57500);
  assert.equal(bs.totalLiabilities, 7500);
  assert.equal(bs.totalEquity, 50000);
});

test("purchase bill + part-payment recognises cash expense only on payment date", () => {
  let posted = emptyPostedPart();
  posted = commit(posted, [
    {
      date: "2026-03-20",
      narration: "Bill Google",
      source: "bill",
      sourceRef: "doc:purchase:Google/2026-03-20",
      document: "purchase:Google/2026-03-20",
      taxBasis: "invoice",
      lines: [
        { accountCode: "800", accountName: "Accounts Payable", accountType: "accounts payable", entityId: "", amount: -23000, taxType: "NONE", description: "Bill" },
        { accountCode: "400", accountName: "Advertising", accountType: "expense", entityId: "", amount: 20000, taxType: "INPUT2", taxBase: 23000, description: "Ads" },
        { accountCode: "820", accountName: "GST", accountType: "gst", entityId: "", amount: 3000, taxType: "INPUT2", description: "GST" },
      ],
    },
    {
      date: "2026-04-05",
      narration: "Pay Google",
      source: "bank",
      sourceRef: "tx:billpay1",
      taxBasis: "payments",
      lines: [
        { accountCode: "bank-1", accountName: "Main Bank", accountType: "bank", entityId: "", amount: -23000, taxType: "NONE", description: "Pay Google" },
        { accountCode: "800", accountName: "Accounts Payable", accountType: "accounts payable", entityId: "", amount: 23000, taxType: "NONE", description: "AP" },
      ],
    },
  ]);

  const res = cashBasisFromPosted(posted, {
    assignments: new Map([["billpay1", "purchase:Google/2026-03-20"]]),
  });
  assertAllBalanced(res.journals);
  assert.equal(res.journals.length, 1);
  const exp = res.journals[0].lines.find((l) => l.accountCode === "400");
  const gst = res.journals[0].lines.find((l) => l.accountCode === "820");
  assert.equal(exp?.amount, 20000);
  assert.equal(gst?.amount, 3000);
});

test("multi-invoice batch payment and split bank lines prorate each invoice independently", () => {
  let posted = emptyPostedPart();
  posted = commit(posted, [
    {
      date: "2026-05-01",
      narration: "INV-1",
      source: "invoice",
      sourceRef: "doc:sales:INV-1",
      document: "sales:INV-1",
      taxBasis: "invoice",
      lines: [
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: 115000, taxType: "NONE", description: "INV-1" },
        { accountCode: "200", accountName: "Sales", accountType: "revenue", entityId: "", amount: -100000, taxType: "OUTPUT2", taxBase: 115000, description: "Sales" },
        { accountCode: "820", accountName: "GST", accountType: "gst", entityId: "", amount: -15000, taxType: "OUTPUT2", description: "GST" },
      ],
    },
    {
      date: "2026-05-02",
      narration: "INV-2",
      source: "invoice",
      sourceRef: "doc:sales:INV-2",
      document: "sales:INV-2",
      taxBasis: "invoice",
      lines: [
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: 57500, taxType: "NONE", description: "INV-2" },
        { accountCode: "210", accountName: "Consulting Income", accountType: "revenue", entityId: "", amount: -50000, taxType: "OUTPUT2", taxBase: 57500, description: "Consulting" },
        { accountCode: "820", accountName: "GST", accountType: "gst", entityId: "", amount: -7500, taxType: "OUTPUT2", description: "GST" },
      ],
    },
    // Unsplit batch bank receipt settling both INV-1 and INV-2
    {
      date: "2026-05-10",
      narration: "Batch receipt",
      source: "bank",
      sourceRef: "tx:batch1",
      taxBasis: "payments",
      lines: [
        { accountCode: "bank-1", accountName: "Main Bank", accountType: "bank", entityId: "", amount: 172500, taxType: "NONE", description: "Batch" },
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: -172500, taxType: "NONE", description: "AR" },
      ],
    },
  ]);

  const res = cashBasisFromPosted(posted, {
    batchAllocations: new Map([
      [
        "batch1",
        [
          { document: "sales:INV-1", amount: 115000 },
          { document: "sales:INV-2", amount: 57500 },
        ],
      ],
    ]),
  });
  assertAllBalanced(res.journals);
  assert.equal(res.proratedSettlementCount, 2);
  const lines = res.journals[0].lines;
  assert.equal(lines.find((l) => l.accountCode === "200")?.amount, -100000);
  assert.equal(lines.find((l) => l.accountCode === "210")?.amount, -50000);
});

test("split bank entries sharing sourceRef disambiguate via txId:1 and txId:2", () => {
  let posted = emptyPostedPart();
  posted = commit(posted, [
    {
      date: "2026-05-01",
      narration: "INV-A",
      source: "invoice",
      sourceRef: "doc:sales:INV-A",
      document: "sales:INV-A",
      taxBasis: "invoice",
      lines: [
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: 10000, taxType: "NONE", description: "AR" },
        { accountCode: "200", accountName: "Sales", accountType: "revenue", entityId: "", amount: -10000, taxType: "ZERORATED", description: "Sales" },
      ],
    },
    {
      date: "2026-05-01",
      narration: "INV-B",
      source: "invoice",
      sourceRef: "doc:sales:INV-B",
      document: "sales:INV-B",
      taxBasis: "invoice",
      lines: [
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: 20000, taxType: "NONE", description: "AR" },
        { accountCode: "210", accountName: "Consulting Income", accountType: "revenue", entityId: "", amount: -20000, taxType: "ZERORATED", description: "Consulting" },
      ],
    },
    {
      date: "2026-05-05",
      narration: "Split part 1",
      source: "bank",
      sourceRef: "tx:split1",
      taxBasis: "payments",
      lines: [
        { accountCode: "bank-1", accountName: "Main Bank", accountType: "bank", entityId: "", amount: 10000, taxType: "NONE", description: "Part 1" },
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: -10000, taxType: "NONE", description: "AR" },
      ],
    },
    {
      date: "2026-05-05",
      narration: "Split part 2",
      source: "bank",
      sourceRef: "tx:split1",
      taxBasis: "payments",
      lines: [
        { accountCode: "bank-1", accountName: "Main Bank", accountType: "bank", entityId: "", amount: 20000, taxType: "NONE", description: "Part 2" },
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: -20000, taxType: "NONE", description: "AR" },
      ],
    },
  ]);

  const res = cashBasisFromPosted(posted, {
    assignments: new Map([
      ["split1:1", "sales:INV-A"],
      ["split1:2", "sales:INV-B"],
    ]),
  });
  assertAllBalanced(res.journals);
  assert.equal(res.journals.length, 2);
  assert.equal(res.journals[0].lines.find((l) => l.accountCode === "200")?.amount, -10000);
  assert.equal(res.journals[1].lines.find((l) => l.accountCode === "210")?.amount, -20000);
});

test("credit note applied to an invoice nets cleanly into cash settlement", () => {
  let posted = emptyPostedPart();
  posted = commit(posted, [
    {
      date: "2026-05-01",
      narration: "INV-200",
      source: "invoice",
      sourceRef: "doc:sales:INV-200",
      document: "sales:INV-200",
      taxBasis: "invoice",
      lines: [
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: 115000, taxType: "NONE", description: "AR" },
        { accountCode: "200", accountName: "Sales", accountType: "revenue", entityId: "", amount: -100000, taxType: "OUTPUT2", taxBase: 115000, description: "Sales" },
        { accountCode: "820", accountName: "GST", accountType: "gst", entityId: "", amount: -15000, taxType: "OUTPUT2", description: "GST" },
      ],
    },
    {
      date: "2026-05-03",
      narration: "CN-1 discount",
      source: "invoice",
      sourceRef: "doc:sales:CN-1",
      document: "sales:CN-1",
      taxBasis: "invoice",
      lines: [
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: -23000, taxType: "NONE", description: "AR" },
        { accountCode: "205", accountName: "Discounts Given", accountType: "revenue", entityId: "", amount: 20000, taxType: "OUTPUT2", taxBase: -23000, description: "Discount" },
        { accountCode: "820", accountName: "GST", accountType: "gst", entityId: "", amount: 3000, taxType: "OUTPUT2", description: "GST" },
      ],
    },
    {
      date: "2026-05-10",
      narration: "Net settlement",
      source: "bank",
      sourceRef: "tx:pay200",
      taxBasis: "payments",
      lines: [
        { accountCode: "bank-1", accountName: "Main Bank", accountType: "bank", entityId: "", amount: 92000, taxType: "NONE", description: "Net paid" },
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: -92000, taxType: "NONE", description: "AR" },
      ],
    },
  ]);

  const res = cashBasisFromPosted(posted, {
    assignments: new Map([["pay200", "sales:INV-200"]]),
    creditNotes: { "sales:CN-1": "sales:INV-200" },
  });
  assertAllBalanced(res.journals);
  const lines = res.journals[0].lines;
  assert.equal(lines.find((l) => l.accountCode === "200")?.amount, -100000);
  assert.equal(lines.find((l) => l.accountCode === "205")?.amount, 20000);
  const gstNet = lines.filter((l) => l.accountCode === "820").reduce((s, l) => s + l.amount, 0);
  assert.equal(gstNet, -12000);
});

test("openingDocuments resolves pre-OsaBooks invoice settlements and unmatched settlements stay balanced", () => {
  let posted = emptyPostedPart();
  posted = commit(posted, [
    {
      date: "2026-04-03",
      narration: "Settlement of opening invoice",
      source: "bank",
      sourceRef: "tx:open1",
      taxBasis: "payments",
      lines: [
        { accountCode: "bank-1", accountName: "Main Bank", accountType: "bank", entityId: "", amount: 11500, taxType: "NONE", description: "Old inv" },
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: -11500, taxType: "NONE", description: "AR" },
      ],
    },
    {
      date: "2026-04-04",
      narration: "Mystery AR deposit",
      source: "bank",
      sourceRef: "tx:unmatched1",
      taxBasis: "payments",
      lines: [
        { accountCode: "bank-1", accountName: "Main Bank", accountType: "bank", entityId: "", amount: 5000, taxType: "NONE", description: "Mystery" },
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: -5000, taxType: "NONE", description: "AR" },
      ],
    },
    {
      date: "2026-04-05",
      narration: "Customer prepayment deposit",
      source: "bank",
      sourceRef: "tx:dep1",
      taxBasis: "payments",
      lines: [
        { accountCode: "bank-1", accountName: "Main Bank", accountType: "bank", entityId: "", amount: 30000, taxType: "NONE", description: "Deposit" },
        { accountCode: "835", accountName: "Customer Deposits", accountType: "current liability", entityId: "", amount: -30000, taxType: "NONE", description: "Deposit" },
      ],
    },
  ]);

  const res = cashBasisFromPosted(posted, {
    assignments: new Map([["open1", "sales:OLD-001"]]),
    openingDocuments: new Map([
      [
        "sales:OLD-001",
        [
          { accountCode: "200", accountName: "Sales", amount: -10000, taxType: "OUTPUT2", taxBase: 11500 },
          { accountCode: "820", accountName: "GST", amount: -1500, taxType: "OUTPUT2" },
        ],
      ],
    ]),
  });

  assertAllBalanced(res.journals);
  // Opening invoice resolved cleanly
  assert.equal(res.journals[0].lines.find((l) => l.accountCode === "200")?.amount, -10000);
  // Unmatched AR receipt flagged in unmatched[] and kept balanced
  assert.equal(res.unmatched.length, 1);
  assert.equal(res.unmatched[0].sourceRef, "tx:unmatched1");
  assert.equal(res.unmatched[0].reason, "no-assignment");
  // Customer deposit stays as liability 835
  assert.equal(res.journals[2].lines.find((l) => l.accountCode === "835")?.amount, -30000);
});

test("same-day reversed entries are excluded from cash basis", () => {
  let posted = emptyPostedPart();
  posted = commit(posted, [
    {
      date: "2026-05-01",
      narration: "Wrong coding",
      source: "bank",
      sourceRef: "tx:rev1",
      taxBasis: "both",
      lines: [
        { accountCode: "bank-1", accountName: "Main Bank", accountType: "bank", entityId: "", amount: -10000, taxType: "NONE", description: "Wrong" },
        { accountCode: "400", accountName: "Advertising", accountType: "expense", entityId: "", amount: 10000, taxType: "NONE", description: "Wrong" },
      ],
    },
  ]);
  const origId = Object.keys(posted.entries)[0];
  posted = reverseEntries(posted, [origId], { postedAt: "2026-05-01T00:01:00Z", postedBy: "test", reason: "Fix" }).posted;

  const res = cashBasisFromPosted(posted);
  assert.equal(res.journals.length, 0);
});

test("cash refund of a sales invoice reverses revenue and GST proportionally", () => {
  let posted = emptyPostedPart();
  posted = commit(posted, [
    {
      date: "2026-05-01",
      narration: "INV-300",
      source: "invoice",
      sourceRef: "doc:sales:INV-300",
      document: "sales:INV-300",
      taxBasis: "invoice",
      lines: [
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: 115000, taxType: "NONE", description: "AR" },
        { accountCode: "200", accountName: "Sales", accountType: "revenue", entityId: "", amount: -100000, taxType: "OUTPUT2", taxBase: 115000, description: "Sales" },
        { accountCode: "820", accountName: "GST", accountType: "gst", entityId: "", amount: -15000, taxType: "OUTPUT2", description: "GST" },
      ],
    },
    {
      date: "2026-05-10",
      narration: "Partial refund INV-300",
      source: "bank",
      sourceRef: "tx:refund300",
      taxBasis: "payments",
      lines: [
        { accountCode: "bank-1", accountName: "Main Bank", accountType: "bank", entityId: "", amount: -57500, taxType: "NONE", description: "Refund" },
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: 57500, taxType: "NONE", description: "AR refund" },
      ],
    },
  ]);

  const res = cashBasisFromPosted(posted, {
    assignments: new Map([["refund300", "sales:INV-300"]]),
  });
  assertAllBalanced(res.journals);
  assert.equal(res.journals[0].lines.find((l) => l.accountCode === "200")?.amount, 50000);
  assert.equal(res.journals[0].lines.find((l) => l.accountCode === "820")?.amount, 7500);
});

test("split bank entries committed out of split-part seq order still match by amount/assignment", () => {
  let posted = emptyPostedPart();
  posted = commit(posted, [
    {
      date: "2026-05-01",
      narration: "INV-43",
      source: "invoice",
      sourceRef: "doc:sales:INV-43",
      document: "sales:INV-43",
      taxBasis: "invoice",
      lines: [
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: 25000, taxType: "NONE", description: "AR" },
        { accountCode: "200", accountName: "Sales", accountType: "revenue", entityId: "", amount: -21739, taxType: "OUTPUT2", taxBase: 25000, description: "Sales" },
        { accountCode: "820", accountName: "GST", accountType: "gst", entityId: "", amount: -3261, taxType: "OUTPUT2", description: "GST" },
      ],
    },
    // Part 2 (AR settlement) committed BEFORE Part 1 (direct fee/sale) in seq order!
    {
      date: "2026-05-08",
      narration: "Split part 2 settles INV-43",
      source: "bank",
      sourceRef: "tx:stripe1",
      taxBasis: "payments",
      lines: [
        { accountCode: "bank-1", accountName: "Main Bank", accountType: "bank", entityId: "", amount: 25000, taxType: "NONE", description: "INV-43" },
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: -25000, taxType: "NONE", description: "AR" },
      ],
    },
    {
      date: "2026-05-08",
      narration: "Split part 1 direct sale",
      source: "bank",
      sourceRef: "tx:stripe1",
      taxBasis: "both",
      lines: [
        { accountCode: "bank-1", accountName: "Main Bank", accountType: "bank", entityId: "", amount: 725, taxType: "NONE", description: "Fee recovery" },
        { accountCode: "200", accountName: "Sales", accountType: "revenue", entityId: "", amount: -630, taxType: "OUTPUT2", taxBase: 725, description: "Sales" },
        { accountCode: "820", accountName: "GST", accountType: "gst", entityId: "", amount: -95, taxType: "OUTPUT2", description: "GST" },
      ],
    },
  ]);

  const res = cashBasisFromPosted(posted, {
    assignments: new Map([["stripe1:2", "sales:INV-43"]]),
  });
  assertAllBalanced(res.journals);
  assert.equal(res.unmatched.length, 0);
  assert.equal(res.proratedSettlementCount, 1);
  assert.equal(res.journals[0].lines.find((l) => l.accountCode === "200")?.amount, -21739);
});

test("an invoice paid outside the bank is recognised on its payment date, against the account it was paid into", () => {
  let posted = emptyPostedPart();
  posted = commit(posted, [
    {
      date: "2026-05-02",
      narration: "INV-300",
      source: "invoice",
      sourceRef: "doc:sales:INV-300",
      document: "sales:INV-300",
      taxBasis: "invoice",
      lines: [
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: 115000, taxType: "NONE", description: "INV-300" },
        { accountCode: "200", accountName: "Sales", accountType: "revenue", entityId: "", amount: -100000, taxType: "OUTPUT2", taxBase: 115000, description: "Course" },
        { accountCode: "820", accountName: "GST", accountType: "gst", entityId: "", amount: -15000, taxType: "OUTPUT2", description: "GST" },
      ],
    },
    {
      // As bills.ts posts a paidOutside payment: the document's source, the payments basis.
      date: "2026-06-15",
      narration: "INV-300 paid: cash",
      source: "invoice",
      sourceRef: "INV-300:paid:1",
      document: "sales:INV-300",
      taxBasis: "payments",
      lines: [
        { accountCode: "610", accountName: "Accounts Receivable", accountType: "accounts receivable", entityId: "", amount: -115000, taxType: "OUTPUT2", description: "INV-300" },
        { accountCode: "090", accountName: "Petty Cash", accountType: "bank", entityId: "", amount: 115000, taxType: "NONE", description: "Paid in cash" },
      ],
    },
  ]);
  const res = cashBasisFromPosted(posted);
  assertAllBalanced(res.journals);
  assert.equal(res.unmatched.length, 0);
  assert.equal(res.excludedAccrualCount, 1);
  const lines = res.journals.flatMap((j) => j.lines.map((l) => ({ ...l, date: j.date })));
  assert.deepEqual(lines.filter((l) => l.accountCode === "200").map((l) => [l.date, l.amount]), [["2026-06-15", -100000]]);
  assert.deepEqual(lines.filter((l) => l.accountCode === "820").map((l) => l.amount), [-15000]);
  assert.deepEqual(lines.filter((l) => l.accountCode === "090").map((l) => l.amount), [115000]);
  assert.equal(lines.filter((l) => l.accountCode === "610").length, 0);
});
