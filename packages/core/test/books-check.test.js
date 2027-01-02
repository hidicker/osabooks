import assert from "node:assert/strict";
import test from "node:test";
import { booksCheck } from "../dist/index.js";

const chart = [
  { code: "200", name: "Sales", type: "Revenue", taxCode: "15% GST on Income" },
  { code: "400", name: "Office Equipment", type: "Expense", taxCode: "15% GST on Expenses" },
  { code: "410", name: "Rent", type: "Expense", taxCode: "15% GST on Expenses" },
  { code: "429", name: "General Expenses", type: "Expense", taxCode: "15% GST on Expenses" },
  { code: "880", name: "Owner A Funds Introduced", type: "Equity", taxCode: "No GST" },
];

const makeTx = (overrides) => ({
  id: "tx-1",
  date: "2026-06-15",
  amount: -10000,
  currency: "NZD",
  serial: "",
  trn: "",
  particulars: "",
  code: "",
  reference: "",
  otherParty: "Supplier",
  origin: "",
  type: "BP",
  batch: "",
  otherPartyAccount: "",
  account: "bnz-cheque",
  occurrence: 1,
  extras: {},
  source: { importer: "bnz", file: "bnz.csv", line: 1 },
  ...overrides,
});

const makeJournal = (overrides) => ({
  transactionId: "tx-1",
  date: "2026-06-15",
  description: "Purchase",
  source: "bank",
  taxBasis: "both",
  lines: [
    { accountCode: "400", accountName: "Office Equipment", amount: 150_000, taxType: "INPUT2" },
    { accountCode: "bnz-cheque", accountName: "BNZ Cheque", amount: -150_000, taxType: "NONE" },
  ],
  ...overrides,
});

test("flags large non-recurring expense over NZ $1,000 low-value asset threshold, skips Rent", () => {
  const txLaptop = makeTx({ id: "tx-laptop", amount: -172_500, otherParty: "PB Tech" });
  const txRent = makeTx({ id: "tx-rent", amount: -250_000, otherParty: "Landlord Ltd" });
  const result = booksCheck({
    chart,
    transactions: [txLaptop, txRent],
    confirmedIds: new Set(["tx-laptop", "tx-rent"]),
    journals: [
      makeJournal({
        transactionId: "tx-laptop",
        lines: [
          { accountCode: "400", accountName: "Office Equipment", amount: 150_000, taxType: "INPUT2" },
          { accountCode: "bnz-cheque", accountName: "BNZ Cheque", amount: -150_000, taxType: "NONE" },
        ],
      }),
      makeJournal({
        transactionId: "tx-rent",
        lines: [
          { accountCode: "410", accountName: "Rent", amount: 250_000, taxType: "INPUT2" },
          { accountCode: "bnz-cheque", accountName: "BNZ Cheque", amount: -250_000, taxType: "NONE" },
        ],
      }),
    ],
    asAt: "2026-07-01",
    jurisdiction: "nz",
  });

  const finding = result.findings.find((f) => f.kind === "asset-as-expense");
  assert.ok(finding, "should flag laptop purchase over $1,000");
  assert.equal(finding.count, 1);
  assert.equal(finding.items[0].transactionId, "tx-laptop");
});

test("flags equal-and-opposite cross-account bank lines coded to P&L as possible transfers", () => {
  const out = makeTx({ id: "tx-out", date: "2026-06-10", amount: -200_000, account: "bnz-cheque", otherParty: "Savings" });
  const inn = makeTx({ id: "tx-in", date: "2026-06-11", amount: 200_000, account: "bnz-savings", otherParty: "Cheque" });
  const result = booksCheck({
    chart,
    transactions: [out, inn],
    confirmedIds: new Set(["tx-out", "tx-in"]),
    codedAccountByTxId: new Map([
      ["tx-out", "429"],
      ["tx-in", "200"],
    ]),
    journals: [],
    asAt: "2026-07-01",
  });

  const finding = result.findings.find((f) => f.kind === "transfer-as-pl");
  assert.ok(finding, "should flag transfer coded to P&L");
  assert.equal(finding.count, 1);
});

test("flags owner deposit coded to Revenue", () => {
  const deposit = makeTx({
    id: "tx-owner",
    date: "2026-06-12",
    amount: 500_000,
    otherParty: "Jane Smith",
    particulars: "Owner funds",
  });
  const result = booksCheck({
    chart,
    transactions: [deposit],
    confirmedIds: new Set(["tx-owner"]),
    codedAccountByTxId: new Map([["tx-owner", "200"]]),
    entities: {
      entities: [{ id: "e1", name: "Kea Co", owners: [{ name: "Jane Smith", share: 1 }] }],
      accounts: { "200": "e1" },
      banks: {},
    },
    journals: [],
    asAt: "2026-07-01",
  });

  const finding = result.findings.find((f) => f.kind === "owner-as-revenue");
  assert.ok(finding, "should flag owner deposit coded to Sales");
  assert.equal(finding.items[0].transactionId, "tx-owner");
});

test("flags large unconfirmed bank lines", () => {
  const big = makeTx({ id: "tx-big", amount: -120_000, otherParty: "Big Supplier" });
  const small = makeTx({ id: "tx-small", amount: -1_500, otherParty: "Coffee" });
  const result = booksCheck({
    chart,
    transactions: [big, small],
    confirmedIds: new Set(),
    journals: [],
    asAt: "2026-07-01",
  });

  const finding = result.findings.find((f) => f.kind === "large-unconfirmed");
  assert.ok(finding);
  assert.equal(finding.count, 1);
  assert.equal(finding.items[0].transactionId, "tx-big");
});

test("monitors NZ $60,000 GST registration threshold for unregistered trading entities", () => {
  const entities = {
    entities: [
      { id: "e-sole", name: "Kea Consulting", kind: "business", gstRegistered: false },
      { id: "e-reg", name: "Already Registered", kind: "business", gstRegistered: true },
    ],
    accounts: { "200": "e-sole" },
    banks: {},
  };
  const journals = [
    // $16,000 in the last 3 months -> projected $64,000/yr (over $60,000)
    makeJournal({
      transactionId: "tx-rev1",
      date: "2026-05-15",
      lines: [
        { accountCode: "bnz-cheque", accountName: "BNZ Cheque", amount: 1_600_000, taxType: "NONE" },
        { accountCode: "200", accountName: "Sales", amount: -1_600_000, taxType: "NONE" },
      ],
    }),
  ];
  const result = booksCheck({
    chart,
    transactions: [],
    confirmedIds: new Set(),
    entities,
    journals,
    asAt: "2026-07-01",
    jurisdiction: "nz",
  });

  assert.equal(result.gstThresholds.length, 1);
  assert.equal(result.gstThresholds[0].status, "over");
  assert.equal(result.gstThresholds[0].projected12Months, 6_400_000);
  const finding = result.findings.find((f) => f.kind === "gst-threshold");
  assert.ok(finding);
  assert.equal(finding.severity, "warn");
});

test("flags a bank line both split and matched whole, and neither one alone", () => {
  const lines = ["both", "split", "matched", "parts", "cleared", "uncoded"].map((id) => makeTx({ id, amount: 11500, otherParty: "Kea Ltd" }));
  const parts = [{ amount: 10000, code: "200", note: "" }, { amount: 1500, code: "429", note: "" }];
  const result = booksCheck({
    chart, transactions: lines, confirmedIds: new Set(), journals: [], asAt: "2026-07-01",
    splits: {
      both: parts, split: parts, parts,
      cleared: [{ amount: 12000, code: "Accounts Receivable - 610", note: "" }, { amount: -500, code: "429", note: "" }],
      uncoded: [{ amount: 10000, note: "" }, { amount: 1500, note: "" }],
    },
    settledWhole: new Map([["both", "INV-1"], ["matched", "INV-2"], ["cleared", "INV-4"], ["uncoded", "INV-5"], ["parts:1", "INV-3"]]),
  });
  const found = result.findings.filter((f) => f.kind === "split-and-matched");
  assert.equal(found.length, 1);
  assert.equal(found[0].count, 1);
  assert.equal(found[0].items[0].transactionId, "both");
  assert.match(found[0].items[0].description, /INV-1/);
});

test("AU GST registration threshold is $150,000 for non-profit entities and $75,000 for businesses", () => {
  const auChart = [
    { code: "200", name: "Sales", type: "Revenue", taxCode: "GST on Income" },
    { code: "201", name: "Donations & Grants", type: "Revenue", taxCode: "GST Free Income" },
  ];
  const entities = {
    entities: [
      { id: "e-biz", name: "Wattle Studio", kind: "business", gstRegistered: false },
      { id: "e-nfp", name: "Bayside Club", kind: "nonprofit", gstRegistered: false },
    ],
    accounts: { "200": "e-biz", "201": "e-nfp" },
    banks: {},
  };
  const journals = [
    // $80,000 for business (over $75,000) and $100,000 for non-profit (well under $150,000).
    makeJournal({
      transactionId: "tx-biz",
      date: "2026-08-15",
      lines: [
        { accountCode: "bank", accountName: "Bank", amount: 8_000_000, taxType: "NONE" },
        { accountCode: "200", accountName: "Sales", amount: -8_000_000, taxType: "NONE" },
      ],
    }),
    makeJournal({
      transactionId: "tx-nfp",
      date: "2026-08-15",
      lines: [
        { accountCode: "bank", accountName: "Bank", amount: 10_000_000, taxType: "NONE" },
        { accountCode: "201", accountName: "Donations & Grants", amount: -10_000_000, taxType: "NONE" },
      ],
    }),
  ];
  const result = booksCheck({
    chart: auChart,
    transactions: [],
    confirmedIds: new Set(),
    entities,
    journals,
    asAt: "2027-01-02",
    jurisdiction: "au",
  });

  const biz = result.gstThresholds.find((g) => g.entityId === "e-biz");
  const nfp = result.gstThresholds.find((g) => g.entityId === "e-nfp");
  assert.equal(biz?.threshold, 7_500_000);
  assert.equal(biz?.status, "over");
  assert.equal(nfp?.threshold, 15_000_000);
  assert.equal(nfp?.status, "ok");
  assert.equal(result.findings.filter((f) => f.kind === "gst-threshold").length, 1);

  // Non-profit exceeding $150,000 IS flagged with $150,000 threshold.
  const overNfp = booksCheck({
    chart: auChart,
    transactions: [],
    confirmedIds: new Set(),
    entities,
    journals: [
      makeJournal({
        transactionId: "tx-nfp-big",
        date: "2026-09-15",
        lines: [
          { accountCode: "bank", accountName: "Bank", amount: 16_000_000, taxType: "NONE" },
          { accountCode: "201", accountName: "Donations & Grants", amount: -16_000_000, taxType: "NONE" },
        ],
      }),
    ],
    asAt: "2027-01-02",
    jurisdiction: "au",
  });
  const nfpFinding = overNfp.findings.find((f) => f.kind === "gst-threshold" && f.entityId === "e-nfp");
  assert.ok(nfpFinding);
  assert.equal(nfpFinding.severity, "warn");
  assert.match(nfpFinding.title, /150000\.00/);
  assert.match(nfpFinding.detail, /non-profit/i);
});

test("AU asset-as-expense uses $20,000 instant write-off for business entities from 1 Jul 2026, $300 for residential rentals", () => {
  const auChart = [
    { code: "400", name: "Office Equipment", type: "Expense", taxCode: "GST on Expenses" },
    { code: "401", name: "Appliances", type: "Expense", taxCode: "Input Taxed" },
  ];
  const entities = {
    entities: [
      { id: "e-biz", name: "Wattle Studio", kind: "business", gstRegistered: true },
      { id: "e-rent", name: "7 Banksia Street", kind: "residential", gstRegistered: false },
    ],
    accounts: { "400": "e-biz", "401": "e-rent" },
    banks: {},
  };

  // Business purchase of $5,000 on 2026-08-15 is below $20,000 instant asset write-off -> NOT flagged.
  const underWriteOff = booksCheck({
    chart: auChart,
    transactions: [makeTx({ id: "tx-cam", date: "2026-08-15", amount: -550_000, otherParty: "Camera House" })],
    confirmedIds: new Set(["tx-cam"]),
    entities,
    journals: [
      makeJournal({
        transactionId: "tx-cam",
        date: "2026-08-15",
        lines: [
          { accountCode: "400", accountName: "Office Equipment", amount: 500_000, taxType: "INPUT" },
          { accountCode: "bank", accountName: "Bank", amount: -500_000, taxType: "NONE" },
        ],
      }),
    ],
    asAt: "2027-01-02",
    jurisdiction: "au",
  });
  assert.equal(underWriteOff.findings.find((f) => f.kind === "asset-as-expense"), undefined);

  // Business purchase of $22,000 on 2026-08-15 IS flagged at the $20,000 threshold.
  const overWriteOff = booksCheck({
    chart: auChart,
    transactions: [makeTx({ id: "tx-van", date: "2026-08-15", amount: -2_420_000, otherParty: "Toyota" })],
    confirmedIds: new Set(["tx-van"]),
    entities,
    journals: [
      makeJournal({
        transactionId: "tx-van",
        date: "2026-08-15",
        lines: [
          { accountCode: "400", accountName: "Office Equipment", amount: 2_200_000, taxType: "INPUT" },
          { accountCode: "bank", accountName: "Bank", amount: -2_200_000, taxType: "NONE" },
        ],
      }),
    ],
    asAt: "2027-01-02",
    jurisdiction: "au",
  });
  const bizAsset = overWriteOff.findings.find((f) => f.kind === "asset-as-expense");
  assert.ok(bizAsset);
  assert.match(bizAsset.title, /20000\.00/);

  // Business purchase of $800 before 1 Jul 2026 still uses the $300 fallback threshold -> FLAGGED.
  const preJulyAsset = booksCheck({
    chart: auChart,
    transactions: [makeTx({ id: "tx-pre", date: "2026-05-15", amount: -88_000, otherParty: "JB Hi-Fi" })],
    confirmedIds: new Set(["tx-pre"]),
    entities,
    journals: [
      makeJournal({
        transactionId: "tx-pre",
        date: "2026-05-15",
        lines: [
          { accountCode: "400", accountName: "Office Equipment", amount: 80_000, taxType: "INPUT" },
          { accountCode: "bank", accountName: "Bank", amount: -80_000, taxType: "NONE" },
        ],
      }),
    ],
    asAt: "2026-06-30",
    jurisdiction: "au",
  });
  const preFinding = preJulyAsset.findings.find((f) => f.kind === "asset-as-expense");
  assert.ok(preFinding);
  assert.match(preFinding.title, /300\.00/);

  // Residential rental purchase of $800 on 2026-08-15 still uses the $300 non-business threshold -> FLAGGED.
  const rentalAsset = booksCheck({
    chart: auChart,
    transactions: [makeTx({ id: "tx-dw", date: "2026-08-15", amount: -80_000, otherParty: "Appliances Online" })],
    confirmedIds: new Set(["tx-dw"]),
    entities,
    journals: [
      makeJournal({
        transactionId: "tx-dw",
        date: "2026-08-15",
        lines: [
          { accountCode: "401", accountName: "Appliances", amount: 80_000, taxType: "NONE" },
          { accountCode: "bank", accountName: "Bank", amount: -80_000, taxType: "NONE" },
        ],
      }),
    ],
    asAt: "2027-01-02",
    jurisdiction: "au",
  });
  const rentFinding = rentalAsset.findings.find((f) => f.kind === "asset-as-expense");
  assert.ok(rentFinding);
  assert.match(rentFinding.title, /300/);
});
