import test from "node:test";
import assert from "node:assert/strict";
import {
  convertPoToBill, dueOn, generateDue, missedWhilePaused, nextDate, pauseSchedule, paymentTermSaid,
  readPaymentTerm, resumeSchedule, scheduleFromInvoice, termOfDates,
} from "../dist/index.js";

test("terms in words are read as days or as a day of the following month", () => {
  assert.deepEqual(readPaymentTerm("Net 30"), { days: 30 });
  assert.deepEqual(readPaymentTerm("2/10 net 30"), { days: 30 });
  assert.deepEqual(readPaymentTerm("14 days"), { days: 14 });
  assert.deepEqual(readPaymentTerm("7"), { days: 7 });
  assert.deepEqual(readPaymentTerm("Due on receipt"), { days: 0 });
  assert.deepEqual(readPaymentTerm("20th of the following month"), { dayOfNextMonth: 20 });
  assert.deepEqual(readPaymentTerm("20th next month"), { dayOfNextMonth: 20 });
  assert.deepEqual(readPaymentTerm("20th of the month following"), { dayOfNextMonth: 20 });
  assert.deepEqual(readPaymentTerm("20th"), { dayOfNextMonth: 20 });
  assert.deepEqual(readPaymentTerm("end of the following month"), { dayOfNextMonth: 31 });
  for (const unclear of ["", undefined, "Net 30 EOM", "as agreed", "45th of next month"]) assert.equal(readPaymentTerm(unclear), null);
});

test("a day of the following month stays that day, and the last day is the last day", () => {
  const term = { dayOfNextMonth: 20 };
  assert.deepEqual(["2026-03-01", "2026-04-01", "2026-12-31"].map((d) => dueOn(d, term)), ["2026-04-20", "2026-05-20", "2027-01-20"]);
  assert.equal(dueOn("2026-01-31", { dayOfNextMonth: 31 }), "2026-02-28");
  assert.equal(dueOn("2026-12-20", { days: 14 }), "2027-01-03");
  assert.equal(paymentTermSaid({ dayOfNextMonth: 22 }), "the 22nd of the following month");
});

test("a document's own dates suggest the term", () => {
  assert.deepEqual(termOfDates("2026-03-01", "2026-04-20"), { dayOfNextMonth: 20 });
  assert.deepEqual(termOfDates("2026-03-10", "2026-04-09"), { days: 30 });
  assert.deepEqual(termOfDates("2026-03-05", "2026-03-20"), { days: 15 });
  assert.equal(termOfDates("2026-03-05", null), null);
});

const invoice = {
  number: "INV-1", kind: "sales", contact: "Kea", reference: "", issued: "2026-02-01", due: "2026-03-20", total: 10000, tax: 0,
  paid: 0, outstanding: 10000, currency: "NZD", status: "Paid",
  lines: [{ description: "Care", accountCode: "200", taxType: "", net: 10000, tax: 0, gross: 10000 }],
};

test("F62: repeats keep the 20th, and paused months can be skipped or billed", () => {
  const schedule = { ...scheduleFromInvoice(invoice, "monthly", "2026-02-01", "s"), made: 1 };
  assert.deepEqual(generateDue([schedule], [], "2026-04-01").invoices.map((i) => i.due), ["2026-04-20", "2026-05-20"]);

  // March was never pressed, then paused on 15 March.
  const paused = pauseSchedule(schedule, "2026-03-15");
  assert.equal(generateDue([paused], [], "2026-09-01").invoices.length, 0);
  assert.deepEqual(missedWhilePaused(paused, "2026-09-01").map((m) => m.date),
    ["2026-04-01", "2026-05-01", "2026-06-01", "2026-07-01", "2026-08-01", "2026-09-01"]);

  const skipping = resumeSchedule(paused, "2026-09-01", "skip");
  assert.deepEqual(skipping.pauses, [{ from: "2026-03-15", to: "2026-09-01" }]);
  const run = generateDue([skipping], [], "2026-10-01");
  assert.deepEqual(run.invoices.map((i) => i.issued), ["2026-03-01", "2026-10-01"], "what was due before the pause is still billed");
  assert.equal(run.schedules[0].made, 3);
  assert.equal(run.schedules[0].passedOver.length, 6);
  assert.equal(nextDate(run.schedules[0]), "2026-11-01");

  const billing = resumeSchedule(paused, "2026-09-01", "bill");
  assert.equal(generateDue([billing], [], "2026-09-01").invoices.length, 7);
});

test("a schedule made before terms were kept still counts days", () => {
  const { dueTerm: _t, ...old } = { ...scheduleFromInvoice(invoice, "monthly", "2026-04-01", "s"), dueDays: 10 };
  assert.equal(generateDue([old], [], "2026-04-01").invoices[0].due, "2026-04-11");
});

test("F71: a bill from an order is not due on the delivery date", () => {
  const po = { number: "PO-1", supplier: "S", reference: "", issued: "2026-01-01", deliveryDate: "2026-01-05", status: "Approved", lines: [], total: 0, tax: 0 };
  assert.equal(convertPoToBill(po, { billNumber: "B", issued: "2026-03-01" }).due, null);
  assert.equal(convertPoToBill(po, { billNumber: "B", issued: "2026-03-01", due: "2026-04-20" }).due, "2026-04-20");
});
