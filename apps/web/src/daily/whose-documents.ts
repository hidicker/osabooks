import { documentsOfUnknownEntity } from "@nzosa/core";
import type { Invoice, PurchaseOrder } from "@nzosa/core";
import { redraw } from "../app.js";
import { record } from "../books.js";
import { booksCurrency } from "../country.js";
import { documentMoney } from "../fx-books.js";
import { state } from "../state.js";
import { savePart } from "../store.js";
import { amountCell, nameCell, note, tellOnPage } from "../ui.js";

/**
 * Invoices, bills and orders that name an entity these books do not have, for
 * somebody to say whose each is. Null when there are none. Nothing is chosen
 * for them: whichever entity it is, its return and its accounts change.
 */
export function whoseDocuments(shown: "sales" | "bills" | "all"): HTMLElement | null {
  const entities = state.ledger.entities?.entities ?? [];
  const lost = documentsOfUnknownEntity(state.ledger, entities);
  const documents: { document: Invoice | PurchaseOrder; who: string; what: string }[] = [
    ...lost.invoices
      .filter((i) => shown === "all" || (i.kind === "sales") === (shown === "sales"))
      .map((i) => ({ document: i, who: i.contact, what: i.kind === "sales" ? "Invoice" : "Bill" })),
    ...(shown === "sales" ? [] : lost.purchaseOrders.map((o) => ({ document: o, who: o.supplier, what: "Purchase order" }))),
  ];
  if (documents.length === 0) return null;

  const box = document.createElement("div");
  box.id = "documents-whose";
  const heading = document.createElement("h3");
  heading.textContent = `Whose are these? (${documents.length})`;
  box.append(
    heading,
    note(
      entities.length === 0
        ? "These name an entity, and these books have none. Add it on Entities & accounts, then say here that they are its."
        : "These name an entity these books do not have, so no entity's page or return holds them. Say whose each is, and save.",
    ),
  );
  const chosen = new Map<Invoice | PurchaseOrder, string>();
  const table = document.createElement("table");
  table.className = "report-table owner-table";
  table.innerHTML = "<thead><tr><th>Document</th><th>Number</th><th>Who</th><th>Date</th><th>Total</th><th>Whose</th></tr></thead>";
  const tbody = document.createElement("tbody");
  for (const { document: one, who, what } of documents) {
    const tr = document.createElement("tr");
    tr.append(nameCell(what), nameCell(one.number), nameCell(who), nameCell(one.issued), amountCell(documentMoney({ currency: one.currency ?? booksCurrency() }, one.total)));
    const pick = document.createElement("select");
    pick.setAttribute("aria-label", `Whose is ${one.number}`);
    for (const [value, text] of [["", "Not decided"], ...entities.map((e) => [e.id, e.name])] as [string, string][]) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = text;
      pick.append(option);
    }
    pick.addEventListener("change", () => {
      if (pick.value === "") chosen.delete(one);
      else chosen.set(one, pick.value);
    });
    const cell = document.createElement("td");
    cell.append(pick);
    tr.append(cell);
    tbody.append(tr);
  }
  table.append(tbody);
  const save = document.createElement("button");
  save.type = "button";
  save.className = "primary";
  save.textContent = "Save whose they are";
  save.disabled = entities.length === 0;
  save.addEventListener("click", () => void keep());
  box.append(table, save);
  return box;

  async function keep(): Promise<void> {
    if (chosen.size === 0) {
      await tellOnPage("Choose whose at least one is.");
      return;
    }
    const placed = <T extends Invoice | PurchaseOrder>(one: T): T => {
      const entityId = chosen.get(one);
      return entityId === undefined ? one : { ...one, entityId };
    };
    const invoices = state.ledger.invoices ?? [];
    const orders = state.ledger.purchaseOrders ?? [];
    const nextInvoices = invoices.map(placed);
    const nextOrders = orders.map(placed);
    state.ledger = {
      ...state.ledger,
      ...(nextInvoices.some((d, i) => d !== invoices[i]) ? { invoices: nextInvoices } : {}),
      ...(nextOrders.some((d, i) => d !== orders[i]) ? { purchaseOrders: nextOrders } : {}),
    };
    // Refused here if one is in a locked period; the page then goes back as it was.
    state.persistent = await savePart(state.ledger, "invoices");
    const named = (id: string | undefined): string => entities.find((e) => e.id === id)?.name ?? "";
    for (const [i, now] of nextInvoices.entries()) {
      const before = invoices[i];
      if (before !== undefined && now !== before) await record("invoice", `${now.number} is ${named(now.entityId)}'s`, before, now, now.number);
    }
    if (nextOrders.some((d, i) => d !== orders[i])) await record("purchaseOrders", "Said whose purchase orders are", orders, nextOrders);
    redraw("invoices");
    redraw("bills");
  }
}
