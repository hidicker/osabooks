import assert from "node:assert/strict";
import test from "node:test";
import { remindedAt, reminderStage, remindersDue, sendReminders, withReminded } from "../dist/index.js";

const bal = (number, contact, due, remaining) => ({
  invoice: { number, contact, kind: "sales", issued: due, due, total: remaining, reference: "" },
  remaining,
});
const settings = { days: [7, 14, 21] };
const contacts = { "Harbour Cafe": { email: "pay@harbour.example" }, "Tui Ridge": { email: "a@tui.example", noReminders: true } };
const run = (balances, sent = {}, extra = {}) =>
  remindersDue({ balances, today: "2026-03-30", settings, sent, contactOf: (n) => contacts[n], ...extra });

test("an invoice's stage is the last of the chosen days it has passed", () => {
  assert.equal(reminderStage(6, [7, 14, 21]), 0);
  assert.equal(reminderStage(7, [7, 14, 21]), 7);
  assert.equal(reminderStage(15, [21, 7, 14]), 14);
  assert.equal(reminderStage(40, [7, 14, 21]), 21);
});

test("changing the days still sends the later step: 7, 14, 21 then 30, 60", () => {
  const late65 = [bal("INV-1", "Harbour Cafe", "2026-01-24", 10000)];
  const days = { settings: { days: [30, 60] } };
  // Reminded at 21 days on the old days: at 65 days late, the one at 60 goes.
  const sent = withReminded({}, { "INV-1": 21 });
  const due = run(late65, sent, days).due;
  assert.deepEqual(due[0].invoices.map((i) => i.stage), [60]);
  assert.equal(run(late65, withReminded(sent, { "INV-1": 60 }), days).due.length, 0);
});

test("a count kept before is read as the step it stood for, and never resends it", () => {
  assert.equal(remindedAt({ "INV-1": 2 }, "INV-1", [7, 14, 21]), 14);
  assert.equal(remindedAt({ "INV-1": 3 }, "INV-1", [30, 60]), 60);
  assert.equal(remindedAt({}, "INV-1", [7]), 0);
  assert.deepEqual(withReminded({ "INV-1": 2, "INV-2": 1 }, { "INV-1": 21 }), { "INV-2": 1, "INV-1|day": 21 });
});

test("a send records the day step", async () => {
  const held = await sendReminders([{ customer: "A", to: "a@a.example", stages: { "INV-1": 14 } }], { sent: { "INV-1": 1 }, log: [] }, async () => {}, async () => {});
  assert.deepEqual(held.sent, { "INV-1|day": 14 });
  assert.deepEqual(held.log[0].invoices, ["INV-1"]);
});

test("unused credit in the same currency holds the reminder, with what to do", () => {
  const balances = [bal("INV-1", "Harbour Cafe", "2026-03-01", 10000)];
  const with_ = (available, currency = "") => run(balances, {}, { books: "NZD", creditOf: () => [{ currency, available }] });
  const all = with_(10000);
  assert.equal(all.due.length, 0);
  assert.match(all.skipped[0].why, /in credit not used yet, which covers what is past due: put it against their invoices/);
  assert.match(with_(4000, "NZD").skipped[0].why, /leaves 60\.00 past due/);
  // Credit in another currency settles none of it.
  assert.equal(with_(10000, "USD").due.length, 1);
});

test("a customer gets one reminder covering everything past due, once at each stage", () => {
  const balances = [bal("INV-1", "Harbour Cafe", "2026-03-20", 10000), bal("INV-2", "Harbour Cafe", "2026-03-27", 5000)];
  const first = run(balances);
  assert.equal(first.due.length, 1);
  assert.equal(first.due[0].pastDue, 15000);
  assert.deepEqual(first.due[0].invoices.map((i) => [i.balance.invoice.number, i.stage]), [["INV-1", 7], ["INV-2", 0]]);
  // Reminded at stage 1: nothing more until one reaches 14 days.
  assert.equal(run(balances, { "INV-1": 1 }).due.length, 0);
});

test("nothing for a paid invoice, one not yet due, a small total, or a customer who asked not to be", () => {
  assert.equal(run([bal("INV-3", "Harbour Cafe", "2026-03-20", 0)]).due.length, 0);
  assert.equal(run([bal("INV-4", "Harbour Cafe", "2026-04-10", 9000)]).due.length, 0);
  assert.equal(run([bal("INV-5", "Harbour Cafe", "2026-03-20", 900)], {}, { settings: { days: [7], minimum: 1000 } }).due.length, 0);
  const off = run([bal("INV-6", "Tui Ridge", "2026-03-01", 9000)]);
  assert.deepEqual(off.skipped, [{ customer: "Tui Ridge", why: "set to have no reminders" }]);
  const nobody = run([bal("INV-7", "Nobody", "2026-03-01", 9000)]);
  assert.deepEqual(nobody.skipped, [{ customer: "Nobody", why: "no email address" }]);
});
