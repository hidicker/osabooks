import test from "node:test";
import assert from "node:assert/strict";
import { parseIifBooks } from "../dist/index.js";

// Which way a receivable or payable posting goes decides what it is. Only its
// size was read once, so a charge or a refund lowered what was owed.

const rows = (list) => list.map((r) => r.join("\t")).join("\n");
const HEAD = [
  ["!ACCNT", "NAME", "ACCNTTYPE"],
  ["ACCNT", "Checking", "BANK"],
  ["ACCNT", "AR", "AR"],
  ["ACCNT", "AP", "AP"],
  ["ACCNT", "Sales", "INC"],
  ["ACCNT", "Rent", "EXP"],
  ["!TRNS", "TRNSTYPE", "DATE", "ACCNT", "NAME", "AMOUNT", "DOCNUM", "MEMO"],
  ["!SPL", "TRNSTYPE", "DATE", "ACCNT", "NAME", "AMOUNT", "DOCNUM", "MEMO"],
  ["!ENDTRNS"],
];
/** One entry: `amount` into the first account, out of the second. */
const entry = (type, date, name, into, outOf, amount, num, splitName = name) => [
  ["TRNS", type, date, into, name, String(amount), num, ""],
  ["SPL", type, date, outOf, splitName, String(-amount), num, ""],
  ["ENDTRNS"],
];
const read = (...entries) => parseIifBooks(rows([...HEAD, ...entries.flat()]), null);
const owed = (books) => books.invoices.map((i) => [i.number, i.kind, i.outstanding]);

/** What the file posts to an account, from every form it came in as. */
const inControl = (books, account, kind) => {
  const sign = kind === "sales" ? 1 : -1;
  const code = books.chart.accounts.find((a) => a.name === account).code;
  let total = 0;
  for (const i of books.invoices) {
    if (i.kind !== kind) continue;
    total += sign * i.total;
    for (const p of i.paidOutside ?? []) total -= sign * p.amount;
  }
  for (const j of books.journals) for (const l of j.lines) if (l.code.endsWith(` - ${code}`)) total += l.amount;
  for (const t of books.transactions) total -= t.amount;
  return total;
};

const INVOICE = entry("INVOICE", "01/05/2026", "Ann", "AR", "Sales", 1000, "1");
const BILL = entry("BILL", "01/05/2026", "Ravi", "Rent", "AP", 1000, "B1");

test("a journal that charges a customer more is owed, not paid", () => {
  const books = read(INVOICE, entry("GENERAL JOURNAL", "01/20/2026", "Ann", "AR", "Sales", 150, "J1"));
  assert.deepEqual(owed(books), [["1", "sales", 100000], ["J1", "sales", 15000]]);
  assert.equal(books.journals.length, 0, "the charge is the document, and not a journal as well");
  assert.deepEqual(books.owing, []);
  assert.equal(inControl(books, "AR", "sales"), 115000);
});

test("a payment then pays the charge", () => {
  const books = read(
    INVOICE,
    entry("GENERAL JOURNAL", "01/20/2026", "Ann", "AR", "Sales", 150, "J1"),
    entry("PAYMENT", "02/01/2026", "Ann", "Checking", "AR", 1150, "9"),
  );
  assert.deepEqual(owed(books), [["1", "sales", 0], ["J1", "sales", 0]]);
  assert.equal(inControl(books, "AR", "sales"), 0);
});

test("a credit memo still lowers what is owed", () => {
  const books = read(INVOICE, entry("CREDIT MEMO", "01/20/2026", "Ann", "AR", "Sales", -150, "C1"));
  assert.deepEqual(owed(books), [["1", "sales", 85000]]);
  assert.deepEqual(books.owing, []);
});

test("a refund cheque to a customer pays no invoice, and is said", () => {
  const books = read(INVOICE, entry("CHECK", "01/20/2026", "Ann", "Checking", "AR", -200, "9"));
  assert.deepEqual(owed(books), [["1", "sales", 100000]]);
  assert.equal(books.payments.length, 0);
  assert.deepEqual(books.owing, [{ name: "Ann", sales: true, quickBooks: 120000, documents: 100000 }]);
  assert.equal(inControl(books, "AR", "sales"), 120000);
});

test("a credit memo refunded in money leaves the invoice as it was", () => {
  const books = read(
    INVOICE,
    entry("CREDIT MEMO", "01/20/2026", "Ann", "AR", "Sales", -200, "C1"),
    entry("CHECK", "01/21/2026", "Ann", "Checking", "AR", -200, "9"),
  );
  assert.deepEqual(owed(books), [["1", "sales", 100000]]);
  assert.deepEqual(books.owing, []);
  assert.equal(inControl(books, "AR", "sales"), 100000);
});

test("the same for vendors: a charge is owed, and money back from one pays no bill", () => {
  const charged = read(BILL, entry("GENERAL JOURNAL", "01/20/2026", "Ravi", "Rent", "AP", 150, "J2"));
  assert.deepEqual(owed(charged), [["B1", "purchase", 100000], ["J2", "purchase", 15000]]);
  assert.equal(inControl(charged, "AP", "purchase"), -115000);

  const back = read(BILL, entry("DEPOSIT", "01/20/2026", "Ravi", "Checking", "AP", 200, "D1"));
  assert.deepEqual(owed(back), [["B1", "purchase", 100000]]);
  assert.deepEqual(back.owing, [{ name: "Ravi", sales: false, quickBooks: 120000, documents: 100000 }]);

  const credited = read(BILL, entry("BILL", "01/20/2026", "Ravi", "AP", "Rent", 150, "VC1"));
  assert.equal(credited.invoices.reduce((sum, i) => sum + i.outstanding, 0), 85000);
});

test("the customer named on the receivable's own line is who is charged", () => {
  const books = read(entry("GENERAL JOURNAL", "01/20/2026", "", "Sales", "AR", -150, "J1", "Ann"));
  assert.deepEqual(books.invoices.map((i) => [i.contact, i.outstanding]), [["Ann", 15000]]);
});

test("an estimate or a purchase order is not owed", () => {
  const books = read(
    entry("ESTIMATE", "01/05/2026", "Ann", "AR", "Sales", 700, "E1"),
    entry("PURCHORD", "01/05/2026", "Ravi", "Rent", "AP", 300, "P1"),
  );
  assert.deepEqual(owed(books), []);
  assert.deepEqual(books.owing, []);
});
