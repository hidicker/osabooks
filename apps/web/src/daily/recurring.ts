import { redraw } from "../app.js";
import { inChosenEntity, record } from "../books.js";
import { $, state } from "../state.js";
import { numberingFor } from "../book-settings.js";
import { savePart } from "../store.js";
import { askChoiceOnPage, askOnPage, note, tellOnPage } from "../ui.js";
import {
  MAX_SCHEDULES,
  RECURRING_FREQUENCIES,
  formatAmount,
  isCreditNote,
  generateDue,
  nextDate,
  findContact,
  missedWhilePaused,
  pauseSchedule,
  paymentTermSaid,
  readPaymentTerm,
  resumeSchedule,
  scheduleFromInvoice,
  termOfDates,
  scheduleProblem,
  localToday,
} from "@nzosa/core";
import type { PaymentTerm, RecurringFrequency, RecurringInvoice } from "@nzosa/core";

/**
 * Invoices that repeat, on the Invoices page.
 *
 * Nothing here runs on its own. A schedule makes its invoices when somebody
 * presses the button, and they arrive as drafts: not in the books, and not
 * in a return, until they are looked at and sent.
 */

const today = (): string => localToday();

const schedules = (): RecurringInvoice[] => state.ledger.recurring ?? [];

/** Said once above the panel after something happens, then cleared. */
let said = "";

async function saveSchedules(next: RecurringInvoice[], what: string): Promise<void> {
  const before = schedules();
  state.ledger = { ...state.ledger, recurring: next };
  state.persistent = await savePart(state.ledger, "invoices");
  await record("recurring", what, before, next);
  redraw("invoices");
}

function button(label: string, onClick: () => void, title?: string, primary = false): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  if (primary) b.className = "primary";
  if (title !== undefined) b.title = title;
  b.addEventListener("click", onClick);
  return b;
}

/** Make what is due, after showing what that would be. */
async function createDue(): Promise<void> {
  const run = generateDue(schedules(), state.ledger.invoices ?? [], today(), numberingFor("sales"));
  if (run.invoices.length === 0) {
    said =
      run.skipped.length > 0
        ? "Nothing could be made: " + run.skipped.map((s) => `${s.contact} — ${s.message}`).join("; ") + "."
        : "Nothing is due yet.";
    redraw("invoices");
    return;
  }
  const listed = run.invoices
    .slice(0, 12)
    .map((i) => `${i.number}  ${i.issued}  ${i.contact}  ${formatAmount(i.total)}`)
    .join("\n");
  const more = run.invoices.length > 12 ? `\n…and ${run.invoices.length - 12} more` : "";
  const yes = await askOnPage(
    `Create ${run.invoices.length} draft invoice${run.invoices.length === 1 ? "" : "s"}?\n\n${listed}${more}\n\n` +
      "They are drafts: not in the books until you send them.",
    "Create drafts",
  );
  if (!yes) return;

  const before = schedules();
  state.ledger = {
    ...state.ledger,
    invoices: [...(state.ledger.invoices ?? []), ...run.invoices],
    recurring: run.schedules,
  };
  state.persistent = await savePart(state.ledger, "invoices");
  // With the schedules' counts: undone together, or the dates taken back
  // would never be billed.
  await record(
    "invoiceBatch",
    `Created ${run.invoices.length} repeating invoice${run.invoices.length === 1 ? "" : "s"} as drafts`,
    null,
    run.invoices,
    undefined,
    [{ kind: "recurring", before, after: run.schedules }],
  );
  said =
    `Created ${run.invoices.length} draft invoice${run.invoices.length === 1 ? "" : "s"}.` +
    (run.skipped.length > 0
      ? " Not made: " + run.skipped.map((s) => `${s.contact} — ${s.message}`).join("; ") + "."
      : "");
  redraw("invoices");
}

/** Start a paused schedule again, asking first about the dates that went by. */
async function resume(schedule: RecurringInvoice): Promise<void> {
  const missed = missedWhilePaused(schedule, today());
  let choice: "bill" | "skip" = "bill";
  if (missed.length > 0) {
    const one = missed.length === 1;
    const dates = missed.slice(0, 8).map((m) => m.date).join(", ") + (missed.length > 8 ? ` and ${missed.length - 8} more` : "");
    const asked = await askChoiceOnPage(
      `${missed.length} invoice${one ? "" : "s"} for ${schedule.contact} came due while this was paused: ${dates}.`,
      [
        ["skip", one ? "Skip it: it is never billed" : "Skip them: they are never billed"],
        ["bill", one ? "Bill it, dated as it was due" : "Bill them, each dated as it was due"],
      ],
      "skip",
      "Resume",
    );
    if (asked === null) return;
    choice = asked === "bill" ? "bill" : "skip";
  }
  await saveSchedules(
    schedules().map((s) => (s.id === schedule.id ? resumeSchedule(s, today(), choice) : s)),
    `Resumed repeating invoice for ${schedule.contact}` +
      (missed.length === 0 ? "" : `, ${missed.length} missed while paused ${choice === "skip" ? "skipped" : "to be billed"}`),
  );
}

function scheduleTable(list: RecurringInvoice[]): HTMLTableElement {
  const table = document.createElement("table");
  table.className = "report";
  table.innerHTML =
    "<thead><tr><th>Contact</th><th>How often</th><th>Next</th><th>Due</th><th>Made</th>" +
    "<th class=\"report-amount\">Amount</th><th></th></tr></thead>";
  const tbody = document.createElement("tbody");

  for (const schedule of list) {
    const tr = document.createElement("tr");
    const next = nextDate(schedule);
    const problem = scheduleProblem(schedule);
    const total = schedule.lines.reduce((sum, line) => sum + line.gross, 0);

    const cells: [string, string | undefined][] = [
      [schedule.contact || "(no contact)", undefined],
      [schedule.frequency, undefined],
      [
        !schedule.active ? "paused" : next === null ? "ended" : next,
        problem === null ? undefined : `Will be skipped: ${problem}.`,
      ],
      [schedule.dueTerm !== undefined ? (schedule.dueTerm === null ? "no due date" : paymentTermSaid(schedule.dueTerm)) : schedule.dueDays === null ? "no due date" : paymentTermSaid({ days: schedule.dueDays }), undefined],
      [
        `${schedule.made}${(schedule.passedOver?.length ?? 0) > 0 ? `, ${schedule.passedOver!.length} skipped` : ""}`,
        (schedule.passedOver?.length ?? 0) > 0 ? "Skipped: dates that came due while it was paused, and were not billed." : undefined,
      ],
    ];
    for (const [text, title] of cells) {
      const td = document.createElement("td");
      td.textContent = text;
      if (title !== undefined) {
        td.title = title;
        td.classList.add("match-off");
      }
      tr.append(td);
    }
    const amount = document.createElement("td");
    amount.className = "report-amount";
    amount.textContent = formatAmount(total);
    tr.append(amount);

    const actions = document.createElement("td");
    actions.className = "report-amount";
    actions.append(
      button(schedule.active ? "pause" : "resume", () => {
        void (schedule.active
          ? saveSchedules(
              schedules().map((s) => (s.id === schedule.id ? pauseSchedule(s, today()) : s)),
              `Paused repeating invoice for ${schedule.contact}`,
            )
          : resume(schedule));
      }),
      button("stop", () => {
        void (async () => {
          const yes = await askOnPage(
            `Stop and remove the repeating invoice for ${schedule.contact}? ` +
              `The ${schedule.made} invoice${schedule.made === 1 ? "" : "s"} already made stay.`,
            "Remove",
          );
          if (!yes) return;
          await saveSchedules(
            schedules().filter((s) => s.id !== schedule.id),
            `Removed repeating invoice for ${schedule.contact}`,
          );
        })();
      }),
    );
    tr.append(actions);
    tbody.append(tr);
  }
  table.append(tbody);
  return table;
}

/** Choose an invoice already written and say how often it repeats. */
function addForm(): HTMLElement {
  const form = document.createElement("div");
  form.className = "invoice-actions";

  const sales = (state.ledger.invoices ?? [])
    // An invoice to repeat: not a credit note, which would credit the
    // customer every month, nor one voided.
    .filter((i) => i.kind === "sales" && i.lines.length > 0 && !isCreditNote(i) && i.status !== "Voided")
    // The entity chosen at the top's, as the list beside it is.
    .filter(inChosenEntity)
    .sort((a, b) => b.issued.localeCompare(a.issued))
    .slice(0, 200);

  const source = document.createElement("select");
  source.setAttribute("aria-label", "Invoice to repeat");
  for (const invoice of sales) {
    const option = document.createElement("option");
    option.value = invoice.number;
    option.textContent = `${invoice.number} — ${invoice.contact} ${formatAmount(invoice.total)}`;
    source.append(option);
  }

  const frequency = document.createElement("select");
  frequency.setAttribute("aria-label", "How often");
  for (const f of RECURRING_FREQUENCIES) {
    const option = document.createElement("option");
    option.value = f;
    option.textContent = f;
    if (f === "monthly") option.selected = true;
    frequency.append(option);
  }

  const start = document.createElement("input");
  start.type = "date";
  start.setAttribute("aria-label", "Date of the first invoice");
  start.title = "The date of the first invoice made. Every later date is counted from it.";
  // "Repeat this invoice" means the next one is a period after it: starting
  // today, repeating today's invoice made its twin at once. One period after
  // the chosen invoice's date, following the invoice and how often, until a
  // date is typed in.
  let startTyped = false;
  const nextPeriod = (): void => {
    if (startTyped) return;
    const invoice = sales.find((i) => i.number === source.value);
    if (invoice === undefined) {
      start.value = today();
      return;
    }
    const after = nextDate({
      ...scheduleFromInvoice(invoice, frequency.value as RecurringFrequency, invoice.issued, "next"),
      made: 1,
      end: null,
    });
    start.value = after ?? today();
  };
  start.addEventListener("input", () => {
    startTyped = true;
  });
  source.addEventListener("change", nextPeriod);
  frequency.addEventListener("change", nextPeriod);
  nextPeriod();

  // When each one is due: the customer's own terms where they have them, else
  // what this invoice's dates look like, which cannot tell 20 days from the
  // 20th. So it is shown, and can be changed.
  const dueKind = document.createElement("select");
  dueKind.setAttribute("aria-label", "When each is due");
  for (const [value, label] of [["days", "days after the date"], ["month", "of the following month"], ["none", "no due date"]] as const) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    dueKind.append(option);
  }
  const dueNumber = document.createElement("input");
  dueNumber.type = "number";
  dueNumber.min = "0";
  dueNumber.step = "1";
  dueNumber.style.width = "5.5em";
  dueNumber.setAttribute("aria-label", "Due: days, or the day of the month");
  dueNumber.title = "How many days, or which day of the month: 31 is the last day of the month.";
  const dueWords = document.createElement("span");
  dueWords.textContent = "due";
  const showTerm = (): void => {
    const invoice = sales.find((i) => i.number === source.value);
    if (invoice === undefined) return;
    const term =
      invoice.due === null
        ? null
        : (readPaymentTerm(findContact(state.ledger.contacts ?? [], invoice.contact)?.terms) ?? termOfDates(invoice.issued, invoice.due));
    dueKind.value = term === null ? "none" : "days" in term ? "days" : "month";
    dueNumber.value = term === null ? "" : String("days" in term ? term.days : term.dayOfNextMonth);
    dueNumber.hidden = term === null;
  };
  dueKind.addEventListener("change", () => {
    dueNumber.hidden = dueKind.value === "none";
    if (dueKind.value === "month" && !(Number(dueNumber.value) >= 1 && Number(dueNumber.value) <= 31)) dueNumber.value = "20";
  });
  source.addEventListener("change", showTerm);
  showTerm();
  /** The term as chosen, or undefined when the number does not make one. */
  const termChosen = (): PaymentTerm | null | undefined => {
    if (dueKind.value === "none") return null;
    const n = Number(dueNumber.value);
    if (dueNumber.value.trim() === "" || !Number.isInteger(n)) return undefined;
    if (dueKind.value === "month") return n >= 1 && n <= 31 ? { dayOfNextMonth: n } : undefined;
    return n >= 0 && n <= 366 ? { days: n } : undefined;
  };

  const add = button(
    "Repeat this invoice",
    () => {
      const invoice = sales.find((i) => i.number === source.value);
      if (invoice === undefined || start.value === "") return;
      if (schedules().length >= MAX_SCHEDULES) {
        said = `Up to ${MAX_SCHEDULES} repeating invoices are kept. Stop one before adding another.`;
        redraw("invoices");
        return;
      }
      const term = termChosen();
      if (term === undefined) {
        void tellOnPage(dueKind.value === "month" ? "The day of the month is 1 to 31." : "Say how many whole days after the date each is due.");
        return;
      }
      const made = scheduleFromInvoice(
        invoice,
        frequency.value as RecurringFrequency,
        start.value,
        crypto.randomUUID(),
        term,
      );
      const problem = scheduleProblem(made);
      if (problem !== null) {
        said = `That invoice cannot repeat: ${problem}.`;
        redraw("invoices");
        return;
      }
      void saveSchedules(
        [...schedules(), made],
        `Set ${invoice.contact} to repeat ${made.frequency} from ${made.start}`,
      );
    },
    "Uses that invoice's contact and lines. The next invoice is made on the date you choose.",
    true,
  );

  form.append(source, frequency, start, dueWords, dueNumber, dueKind, add);
  return form;
}

/** The repeating-invoices panel at the top of the Invoices page. */
export function renderRecurring(): void {
  const body = $("recurring-body");
  body.textContent = "";

  const list = schedules();
  const due = generateDue(list, state.ledger.invoices ?? [], today(), numberingFor("sales")).invoices.length;

  const details = document.createElement("details");
  details.className = "fold-section";
  details.open = true;
  const summary = document.createElement("summary");
  summary.textContent =
    list.length === 0
      ? "Repeating invoices"
      : `Repeating invoices — ${list.length}${due > 0 ? `, ${due} due` : ""}`;
  details.append(summary);

  if (said !== "") {
    details.append(note(said));
    said = "";
  }

  if (list.length === 0) {
    details.append(
      note(
        "An invoice that goes out on a schedule: the same lines to the same customer every week, month " +
          "or year. Each one is made as a draft when you press the button, so nothing reaches the books unseen.",
      ),
    );
  } else {
    details.append(scheduleTable(list));
    const row = document.createElement("div");
    row.className = "invoice-actions";
    row.append(
      button(
        due > 0 ? `Create ${due} due invoice${due === 1 ? "" : "s"}` : "Create due invoices",
        () => void createDue(),
        "Makes every invoice that has come due, as a draft, after showing you the list.",
        due > 0,
      ),
    );
    details.append(row);
  }

  if ((state.ledger.invoices ?? []).some((i) => i.kind === "sales" && i.lines.length > 0)) {
    details.append(addForm());
  } else if (list.length === 0) {
    details.append(note("Create an invoice first, then set it to repeat here."));
  }

  body.append(details);
}
