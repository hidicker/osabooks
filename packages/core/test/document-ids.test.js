// F64: two suppliers can each send a bill "1001", and a number can be corrected
// after a bill is posted. Every document keeps one id for life.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  agedReport, documentId, documentKey, documentLinkName, documentNamed, documentNumberOf, documentPaidAs, documentsInPlay, DocumentIndex,
  documentsFromRows, invoiceBalances, lockWatchChanges, parseXeroInvoices, postInvoice, sharesNumber, validateInvoices, withDocumentId, withHeldIds,
} from "../dist/index.js";

const doc = (number, contact, total, extra = {}) => ({
  number, kind: "purchase", contact, reference: "", issued: "2026-04-01", due: null, total, tax: 0, paid: 0, outstanding: total,
  currency: "NZD", status: "Awaiting Payment",
  lines: [{ description: "Parts", accountCode: "400", taxType: "No GST", net: total, tax: 0, gross: total }], ...extra,
});
const first = doc("1001", "Kea Parts", 10_000);
const second = withDocumentId(doc("1001", "Tui Freight", 25_000), [first]);

test("a document saved before ids keeps the key it always had", () => {
  assert.equal(documentKey(first), "purchase:1001");
  assert.equal(postInvoice(first, { code: "800", name: "Accounts Payable" }).document, "purchase:1001");
  assert.deepEqual(withDocumentId(doc("1002", "Kea Parts", 1), [first]), doc("1002", "Kea Parts", 1), "and a number that is free needs no id");
});

test("two suppliers' bills of one number are two documents, paid and aged apart", () => {
  assert.notEqual(documentKey(first), documentKey(second));
  const paid = [{ document: documentKey(second), amount: -25_000, date: "2026-04-05" }];
  const balances = invoiceBalances([first, second], paid);
  assert.equal(balances.get(documentKey(first)).remaining, 10_000);
  assert.equal(balances.get(documentKey(second)).remaining, 0);
  const aged = agedReport({ kind: "purchase", invoices: [first, second], payments: paid, asAt: "2026-04-30" });
  assert.deepEqual(aged.contacts.map((c) => [c.contact, c.total]), [["Kea Parts", 10_000]]);
});

test("one supplier cannot use a number twice, in any letters; a sale's number is used once by anybody", () => {
  assert.equal(sharesNumber(first, second), false);
  assert.equal(sharesNumber(first, doc(" 1001 ", "kea  parts", 5)), true);
  assert.equal(sharesNumber(doc("a1", "Old name", 5, { contactId: "c1" }), doc("A1", "New name", 5, { contactId: "c1" })), true);
  assert.equal(sharesNumber(doc("INV-1", "A", 5, { kind: "sales" }), doc("INV-1", "B", 5, { kind: "sales" })), true);
  assert.equal(validateInvoices([first, second]).length, 0);
  assert.equal(validateInvoices([first, doc("1001", "Kea Parts", 9)]).filter((p) => /duplicate/.test(p.message)).length, 1);
});

test("renumbered, a document keeps its key, and its old number is free without taking over what was matched", () => {
  const corrected = { ...first, number: "1010", id: documentId(first) };
  assert.equal(documentKey(corrected), documentKey(first));
  const next = withDocumentId(doc("1001", "Kea Parts", 7_000), [corrected]);
  const index = new DocumentIndex([corrected, next]);
  assert.equal(index.resolve("purchase:1001"), corrected);
  assert.equal(index.resolve("1001"), corrected, "a bare number from older books is the document that had it");
  assert.equal(documentNumberOf("purchase:1001", [corrected, next]), "1010");
  assert.equal(documentNumberOf("purchase:gone", []), "gone");
});

test("a link names one document, by number where that is enough", () => {
  const all = [first, second, doc("77", "Kea Parts", 1)];
  for (const d of all) assert.equal(documentNamed("purchase", documentLinkName(d, all), all), d);
  assert.equal(documentLinkName(all[2], all), "77");
  assert.equal(documentNamed("sales", "1001", all), undefined);
});

test("a payment Xero names by number goes to the supplier the bank line names, or to nobody", () => {
  const line = { amount: -3_000, otherParty: "TUI FREIGHT LTD", particulars: "" };
  assert.equal(documentPaidAs("1001", [first, second], line), second);
  assert.equal(documentPaidAs("1001", [first, second], { ...line, otherParty: "card 123" }), undefined);
  assert.equal(documentPaidAs("1001", [first, second], { ...line, otherParty: "card 123", amount: -10_000 }), first);
});

const xero = (rows) => "ContactName,InvoiceNumber,InvoiceDate,DueDate,Total,TaxTotal,InvoiceAmountPaid,InvoiceAmountDue,Description,Quantity,LineAmount,AccountCode,TaxType,TaxAmount,Currency,Type,Status,Reference,EmailAddress,InventoryItemCode\n" +
  rows.map(([who, number, date, total]) => `${who},${number},${date},,${total},0,0,${total},x,1,${total},400,No GST,0,NZD,Bill,Authorised,,,`).join("\n");

test("a Xero file's shared bill numbers stay as the suppliers wrote them, and loading it again keeps every key", () => {
  const rows = [["Kea Parts", "1001", "01/04/2026", "100.00"], ["Tui Freight", "1001", "02/04/2026", "250.00"]];
  const read = parseXeroInvoices(xero(rows)).invoices;
  assert.deepEqual(read.map((i) => i.number), ["1001", "1001"]);
  assert.equal(new Set(read.map(documentKey)).size, 2);
  const again = withHeldIds(parseXeroInvoices(xero([...rows].reverse())).invoices, read);
  assert.deepEqual(Object.fromEntries(again.map((i) => [i.contact, documentKey(i)])), Object.fromEntries(read.map((i) => [i.contact, documentKey(i)])));
});

test("a bill an earlier import named with its date is the same bill when loaded again", () => {
  const held = [doc("1001/2026-04-01", "Kea Parts", 10_000), doc("1001/2026-04-02", "Tui Freight", 25_000, { issued: "2026-04-02" })];
  const read = withHeldIds([doc("1001", "Tui Freight", 25_000, { issued: "2026-04-02" }), doc("1001", "Kea Parts", 10_000)], held);
  assert.deepEqual(read.map(documentKey), ["purchase:1001/2026-04-02", "purchase:1001/2026-04-01"]);
  assert.deepEqual(read.map((i) => i.number), ["1001", "1001"]);
});

test("loaded beside documents that stay, one never takes their id", () => {
  const claim = doc("1001", "Ana", 500, { claim: true });
  const [loaded] = withHeldIds([doc("1001", "Kea Parts", 10_000)], [], [claim]);
  assert.notEqual(documentKey(loaded), documentKey(claim));
});

test("bills open at the start are found by supplier and number", () => {
  const early = [doc("1001", "Kea Parts", 10_000, { issued: "2026-03-01" }), { ...second, issued: "2026-03-01" }];
  const items = [{ number: "1001", contact: "Tui Freight", date: "2026-03-01", due: null, owing: 4_000 }];
  const inPlay = documentsInPlay(early, "2026-04-01", [{ kind: "purchase", asAt: "2026-03-31", items }]);
  assert.deepEqual(inPlay.map((i) => [i.contact, i.broughtForward]), [["Tui Freight", 4_000]]);
  const spelt = documentsInPlay([early[0]], "2026-04-01", [{ kind: "purchase", asAt: "2026-03-31", items: [{ ...items[0], contact: "KEA PARTS LTD" }] }]);
  assert.equal(spelt[0].broughtForward, 4_000, "one the list spells its own way is still found by number");
});

test("the next bill number is never given to a document whose id is taken", () => {
  const renumbered = { ...doc("A-9", "Kea Parts", 1), id: "BILL-0001" };
  const [made] = documentsFromRows([{ date: "2026-04-01", contact: "Tui", reference: "", description: "", accountCode: "400", taxType: "", gross: 100, due: null }], "purchase", [renumbered], { taxed: () => false, currency: "NZD", status: "Draft" });
  assert.equal(made.number, "BILL-0001");
  assert.notEqual(documentKey(made), documentKey(renumbered));
});

test("a year lock: two bills of one number are each compared with themselves, and a renumbering is a change", () => {
  const changes = (after) => lockWatchChanges("invoices", [first, second], after, "2026-04-30", null, []).length;
  assert.equal(changes([second, first]), 0);
  assert.equal(changes([first, { ...second, total: 1 }]), 1);
  assert.equal(changes([{ ...first, number: "1010", id: "1001" }, second]), 1);
});

test("the database rule keys documents the same way", () => {
  const sql = readFileSync(new URL("../../../supabase/migrations/20270102100000_lock_watch_finds_documents_by_id.sql", import.meta.url), "utf8");
  assert.match(sql, /coalesce\(doc ->> 'id', doc ->> 'number', ''\)/);
  assert.doesNotMatch(sql, /coalesce\(t ->> 'number', ''\) as doc_key/);
});
