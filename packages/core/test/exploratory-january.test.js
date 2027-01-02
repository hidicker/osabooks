import assert from "node:assert/strict";
import test from "node:test";
import {
  AU_RENTAL_SCHEDULE, KR_BUSINESS_STATEMENT, KR_RENTAL_STATEMENT, SCHEDULE_C, SCHEDULE_E,
  applyDueDates, completeTask, decodeText, dedupeKey, defaultIr4ExpensePlacement, defaultIr4IncomeClass, defaultIr7ExpensePlacement, defaultIr7IncomeClass,
  emptyIr4Inputs, emptyIr7Inputs, formLineFor, grossMarginByItem, importFile, ir4Worksheet, ir7Worksheet, krVatReturn, mergeAccount, nestSubAccounts, notInChartFile,
  paidTo, recodeElsewhere, redactPii, renameAccount, salesBy, statementFromFigures, tier3ReportHtml, tier3Statements,
} from "../dist/index.js";

// Faults found by trying 50 features, January 2027 (F88 to F105). Invented names and figures.

test("F88: a form's line is guessed from whole words", () => {
  const on = (form, name) => formLineFor(form, name, "expense");
  assert.deepEqual(["Taxi fares", "Property taxes", "Office rent", "Current account fees", "Parental leave", "Equipment lease", "Accounting", "Parent teacher gifts"].map((n) => on(SCHEDULE_C, n)),
    ["24a", "23", "20b", "27a", "27a", "20a", "17", "27a"]);
  assert.deepEqual(["Taxis", "Council rates", "Accountant"].map((n) => on(SCHEDULE_E, n)), ["6", "16", "10"]);
  assert.deepEqual(["Taxi", "임차료", "세금과공과", "Current repairs", "Rent"].map((n) => on(KR_BUSINESS_STATEMENT, n)), ["travel", "rent", "taxes", "repairs", "rent"]);
  assert.equal(on(KR_RENTAL_STATEMENT, "Taxi"), "other");
  assert.equal(on(AU_RENTAL_SCHEDULE, "Taxis to inspections"), "travel");
  assert.equal(formLineFor(SCHEDULE_C, "Immigrant services income", "income"), "1");
});

const invoice = (over) => ({ number: "1", kind: "sales", contact: "A", reference: "", issued: "2026-05-01", due: null, total: 100, tax: 0, paid: 0, outstanding: 100, currency: "NZD", status: "Approved", lines: [], ...over });

test("F89: a bill takes no due date from another supplier's bill of the same number", () => {
  const dates = [{ kind: "purchase", number: "1001", contact: "Alpha Ltd", due: "2026-06-20" }];
  const due = (contact) => applyDueDates([invoice({ kind: "purchase", number: "1001", contact })], dates).invoices[0].due;
  assert.equal(due("Beta Ltd"), null);
  assert.equal(due("alpha  LTD."), "2026-06-20");
  const jobs = [{ kind: "purchase", number: "7", contact: "Alpha:Kitchen", due: "2026-06-20" }];
  assert.equal(applyDueDates([invoice({ kind: "purchase", number: "7", contact: "Kitchen" })], jobs).filled, 1);
  // Our own numbers are one to a document, whatever the other system calls the customer.
  assert.equal(applyDueDates([invoice({ number: "INV-9", contact: "J Smith" })], [{ kind: "sales", number: "INV-9", contact: "Smith, J", due: "2026-07-01" }]).filled, 1);
});

test("F90: a discount line comes off sales, and a credit note counts one way however it was written", () => {
  const line = (net, over = {}) => ({ description: "x", accountCode: "200", taxType: "", net, tax: 0, gross: net, ...over });
  const sold = invoice({ total: 90_000, lines: [line(100_000, { itemCode: "w", quantity: 10 }), line(-10_000, { description: "Discount", quantity: 1 })] });
  const period = { from: "2026-04-01", to: "2027-03-31" };
  assert.equal(salesBy([sold], period, "customer").net, 90_000);
  assert.deepEqual(salesBy([sold], period, "item").rows.map((r) => [r.name, r.quantity, r.net]), [["w", 10, 100_000], ["Discount", -1, -10_000]]);
  const credit = (net) => invoice({ number: "CN", total: -9_000, lines: [line(net, { itemCode: "w", quantity: 1 }), line(-net / 10, { description: "Discount" })] });
  for (const net of [10_000, -10_000]) {
    const back = salesBy([sold, credit(net)], period, "item");
    assert.equal(back.net, 81_000);
    assert.deepEqual(back.rows.map((r) => r.quantity), [9, -1]);
  }
  const margin = grossMarginByItem([sold], [{ id: "w", name: "Widget", kind: "product" }], new Map(), period);
  assert.equal(margin.salesNet, 90_000);
});

test("F91: a new code reaches products, assets, tax rates, tenancies, other countries' payroll and return choices", () => {
  const from = { code: "404", name: "Bank Fees" };
  const to = { code: "405", name: "Bank Charges" };
  const books = {
    untouched: 1,
    items: [{ id: "i", name: "Tea", kind: "product", purchaseAccountCode: "404", cogsAccountCode: "404", inventoryAccountCode: "630" }],
    assets: [{ number: "FA-1", assetAccountCode: "404", depreciationAccountCode: "416", accumulatedDepreciationAccountCode: "404", proceedsAccountCode: "404" }],
    salesTaxRates: [{ id: "r", name: "WA", percent: 10, accountCode: "404" }],
    stockAdjustments: [{ id: "s", accountCode: "404" }],
    tenancies: [{ id: "t", accounts: ["404", "405"], sources: [{ accounts: ["404"] }] }],
    auPayroll: { employees: [], accounts: { wages: "404" } },
    usPayroll: { employees: [], accounts: { wages: "Bank Fees - 404" } },
    settings: { hideCodes: true, assetExpense: { Vehicles: "404" } },
    tier4Lines: { 404: "otherPaid" },
    ir7Returns: { "e|2027": { classes: {}, placements: { 404: "general" }, rlwt: 5 } },
    trustReturns: { "t|2027": { placementsOfBalances: { 404: "land" } } },
    ir9Returns: { "s|2027": { shares: { 404: 50, 405: 20 } } },
  };
  const before = structuredClone(books);
  const { stores } = recodeElsewhere(books, from, to);
  assert.deepEqual(books, before, "what it was given is not touched");
  assert.equal(stores.untouched, 1);
  assert.deepEqual(stores.items[0], { ...before.items[0], purchaseAccountCode: "405", cogsAccountCode: "405" });
  assert.deepEqual(stores.assets[0], { number: "FA-1", assetAccountCode: "405", depreciationAccountCode: "416", accumulatedDepreciationAccountCode: "405", proceedsAccountCode: "405" });
  assert.equal(stores.salesTaxRates[0].accountCode, "405");
  assert.equal(stores.stockAdjustments[0].accountCode, "405");
  assert.deepEqual([stores.tenancies[0].accounts, stores.tenancies[0].sources[0].accounts], [["405"], ["405"]]);
  assert.equal(stores.auPayroll.accounts.wages, "405");
  assert.equal(stores.usPayroll.accounts.wages, "Bank Charges - 405", "a label stays a label");
  assert.deepEqual(stores.settings, { hideCodes: true, assetExpense: { Vehicles: "405" } });
  assert.deepEqual(stores.tier4Lines, { 405: "otherPaid" });
  assert.deepEqual(stores.ir7Returns["e|2027"], { classes: {}, placements: { 405: "general" }, rlwt: 5 });
  assert.deepEqual(stores.trustReturns["t|2027"].placementsOfBalances, { 405: "land" });
  assert.deepEqual(stores.ir9Returns["s|2027"].shares, { 405: 20 }, "the account merged into keeps its own");
  assert.doesNotMatch(JSON.stringify(stores), /404/);
});

test("F91: sub-accounts follow their parent when it is renamed or merged", () => {
  const A = (code, name, parent) => ({ code, name, type: "Expense", taxCode: "", description: "", ...(parent ? { parent } : {}) });
  const refs = (chart) => ({ chart, overrides: {}, splits: {}, rules: undefined, accountEntities: {} });
  const chart = [A("449", "Motor"), A("449.1", "Fuel", "449"), A("500", "Travel", "480"), A("480", "Away")];
  const renamed = renameAccount(refs(chart), chart[0], { code: "450", name: "Motor" }, "Motor - 449", "Motor - 450").chart;
  assert.equal(renamed[1].parent, "450");
  assert.equal(mergeAccount(refs(chart), chart[0], chart[3], "Motor - 449", "Away - 480").chart[0].parent, "480");
  assert.equal(mergeAccount(refs(chart), chart[0], chart[2], "Motor - 449", "Travel - 500").chart[0].parent, "480", "one level only");
  assert.equal("parent" in mergeAccount(refs(chart), chart[0], chart[1], "Motor - 449", "Fuel - 449.1").chart[0], false, "never its own parent");
});

const ofx = (lines) => `OFXHEADER:100\n<OFX><STMTRS><CURDEF>USD<BANKACCTFROM><ACCTID>1</BANKACCTFROM><BANKTRANLIST>${lines.map(([amount, name], i) => `<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260501<TRNAMT>${amount}<FITID>${i}<NAME>${name}`).join("\n")}</BANKTRANLIST></STMTRS></OFX>`;
const readOfx = (text) => importFile(text, { file: "a.ofx" }).transactions;

test("F92: an OFX file's names and grouped amounts are read as written", () => {
  const read = readOfx(ofx([["-1,234", "Marks &amp; Spencer"], ["12,30", "AT&T"], ["1,234.50", "Caf&#233; &lt;b&gt;"], ["1.234,56", "x"], ["-1,234,567", "y"]]));
  assert.deepEqual(read.map((t) => t.amount), [-123_400, 1_230, 123_450, 123_456, -123_456_700]);
  assert.deepEqual(read.slice(0, 3).map((t) => t.otherParty), ["Marks & Spencer", "AT&T", "Café <b>"]);
  // A line held from before, its "&amp;" as it came, is the same line read again.
  assert.equal(dedupeKey({ ...read[0], otherParty: "Marks &amp; Spencer" }), dedupeKey(read[0]));
});

test("F92: a long OFX file is read in time that grows with it, not with its square", () => {
  const read = readOfx(ofx(Array.from({ length: 20_000 }, (_, i) => [`-${i + 1}.00`, `Shop ${i}`])));
  assert.equal(read.length, 20_000);
});

test("F93: other countries' personal numbers are masked, and dates, amounts and codes are not", () => {
  const out = (text) => redactPii(text);
  assert.equal(out("SSN 123-45-6789"), "SSN [tax number]");
  assert.equal(out("EIN 12-3456789."), "EIN [tax number].");
  for (const phone of ["(415) 555-0134", "415-555-0134", "1-415-555-0134", "415.555.0134"]) assert.equal(out(`call ${phone} now`), "call [phone] now", phone);
  assert.equal(out("900101-1234567"), "[ID number]");
  assert.equal(out("BSB 062-000 Acc 12345678"), "BSB [bank account]");
  assert.equal(out("BSB: 062000"), "BSB: [bank account]");
  assert.equal(out("to 1234567890123"), "to [bank account]");
  const plain = "INV-0042, PO 100-200, 2026-03-31 to 2027-03-31, 31/03/2026, $1,234,567,890.50, $12345678901, code 429-10, id ab1234567890cd, 09:30-17:00";
  assert.equal(out(plain), plain);
});

test("F94: a file of two bytes to a letter is read, with its mark or without", () => {
  const text = "Date\tAmount\tCafé – 가\r\n2026-05-01\t12.00\tx";
  const le = Uint8Array.from([...text].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8]));
  const be = Uint8Array.from([...text].flatMap((c) => [c.charCodeAt(0) >> 8, c.charCodeAt(0) & 255]));
  assert.equal(decodeText(Uint8Array.from([0xff, 0xfe, ...le])), text);
  assert.equal(decodeText(Uint8Array.from([0xfe, 0xff, ...be])), text);
  assert.equal(decodeText(le), text);
  assert.equal(decodeText(be), text);
  assert.equal(decodeText(new TextEncoder().encode(text)), text);
});

test("F95: a sub-account of a sub-account stays on the report, once", () => {
  const codes = (parents, items) => nestSubAccounts(items, (c) => c, (c) => parents[c]).filter((r) => r.kind === "line").map((r) => r.item);
  assert.deepEqual(codes({ B: "A", C: "B" }, ["A", "B", "C", "D"]), ["A", "B", "C", "D"]);
  assert.deepEqual(codes({ B: "A", C: "B" }, ["C"]), ["C"]);
  assert.deepEqual(codes({ A: "B", B: "A" }, ["A", "B"]), ["A", "B"], "parents in a circle");
  assert.deepEqual(codes({ A: "B", B: "A", C: "A" }, ["C", "A", "B"]).sort(), ["A", "B", "C"]);
});

test("F96: a monthly job of the 31st is back on the 31st after February", () => {
  let task = { id: "1", what: "Inspect", repeat: "monthly", due: "2027-01-31" };
  const due = [];
  for (let i = 0; i < 4; i += 1) {
    task = completeTask(task, task.due);
    due.push(task.due);
  }
  assert.deepEqual(due, ["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]);
  assert.equal("day" in task, false);
});

test("F97: a voided bill's payment is not money paid", () => {
  const bill = (status) => invoice({ kind: "purchase", contact: "Kea", status, paidOutside: [{ date: "2026-05-02", amount: 500, accountCode: "800" }] });
  assert.equal(paidTo("Kea", [], {}, [bill("Voided"), bill("Approved")], { from: "2026-04-01", to: "2027-03-31" }).allTime, 500);
});

test("F99: an account whose code the file does not have is gone, though another has its name", () => {
  const A = (code, name) => ({ code, name, type: "", taxCode: "", description: "" });
  assert.deepEqual(notInChartFile([A("400", "Rent"), A("", "Till"), A("500", "Gas")], [A("410", "Rent"), A("600", "Till"), A("", "Gas")]).map((a) => a.code), ["400"]);
});

test("F100: Korean VAT takes in the adjustments", () => {
  const vat = krVatReturn({ box5: 11_000, box8: 1_000, box9: 50, box12: 300, box13: 20 });
  assert.deepEqual([vat.taxBase, vat.outputVat, vat.inputVat, vat.payable], [10_000, 1_050, 320, 730]);
});

test("F101: New Zealand return boxes are guessed from whole words", () => {
  const names = ["Warehouse storage income", "Homeware sales", "Coffee house sales", "Current sales", "House rent", "Flat 2 rent", "Rent received", "Capital coast contract", "Capital contributed", "Sale of residential property", "Sale of property"];
  assert.deepEqual(names.map((name) => defaultIr7IncomeClass({ name })), ["business", "business", "business", "business", "residential", "residential", "rental", "business", "notIncome", "property", "property"]);
  assert.deepEqual(names.slice(0, 5).map((name) => defaultIr4IncomeClass({ name })), ["business", "business", "business", "business", "residential"]);
  for (const place of [defaultIr7ExpensePlacement, defaultIr4ExpensePlacement]) {
    assert.deepEqual(["Private label packaging", "Personal protective equipment", "Private use", "Refinement tools"].map((name) => place({ name })), ["business", "business", "none", "business"]);
  }
});

test("F102: a property sale in the books is asked about, never left out of a return without a word", () => {
  const given = { income: [{ code: "1", name: "Sale of property", amount: 5_000_000 }], expenses: [], holders: [{ id: "a", name: "A", percent: 100, irdNumber: "1" }], kind: "partnership" };
  const sheet = ir7Worksheet({ ...given, inputs: emptyIr7Inputs() });
  assert.equal(sheet.nil, false);
  assert.match(sheet.problems[0], /\$50,000\.00 from property sales/);
  assert.deepEqual(ir7Worksheet({ ...given, inputs: { ...emptyIr7Inputs(), propertySales: 0 } }).problems, []);
  assert.match(ir4Worksheet({ ...given, inputs: emptyIr4Inputs(), year: 2026 }).problems.join(), /from property sales/);
});

test("F104: a Tier 3 report shows last year's lines that have nothing this year, so its totals add up", () => {
  const A = (code, name, type) => ({ code, name, type, taxCode: "", description: "" });
  const chart = [A("100", "Cheque account", "Bank"), A("210", "Donations", "Revenue"), A("225", "Capital grant", "Revenue"), A("740", "Equipment", "Fixed Asset"), A("960", "Hall fund", "Equity")];
  const j = (date, ...lines) => ({ transactionId: date, date, narration: "", source: "manual", taxBasis: "both", lines: lines.map(([accountCode, amount]) => ({ accountCode, accountName: "", amount, taxType: "NONE", description: "" })) });
  const journals = [j("2025-05-01", ["100", 700_000], ["225", -700_000]), j("2025-05-02", ["740", 300_000], ["960", -300_000]), j("2026-05-01", ["100", 100_000], ["210", -100_000]), j("2026-05-02", ["960", 300_000], ["740", -300_000])];
  const at = (y) => tier3Statements({ journals, chart, from: `${y - 1}-04-01`, to: `${y}-03-31` });
  const cash = (y) => statementFromFigures(y, `${y - 1}-04-01`, `${y}-03-31`, {});
  const html = tier3ReportHtml({
    entity: { name: "Hall Society", legalForm: "Incorporated society" }, gstRegistered: false, statements: at(2027), previous: at(2026), cash: cash(2027), previousCash: cash(2026), inputs: {},
    performance: { activities: [], relatedParties: [], approvedBy: [], assets: [], liabilities: [], outputs: [] },
  });
  const row = (label) => new RegExp(`<td>${label}</td><td class="n">([^<]*)</td><td class="n">([^<]*)</td>`).exec(html)?.slice(1);
  assert.deepEqual(row("Capital grants and donations"), ["0", "7,000"]);
  assert.deepEqual(row("Property, plant and equipment"), ["0", "3,000"]);
  assert.deepEqual(row("Hall fund"), ["0", "3,000"]);
  assert.deepEqual(row("Surplus or deficit for the year"), ["1,000", "7,000"]);
  assert.ok(html.indexOf("Donations, koha") < html.indexOf("Capital grants and donations"), "in the standard's order");
});
