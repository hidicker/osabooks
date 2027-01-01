import assert from "node:assert/strict";
import test from "node:test";
import { documentsOfUnknownEntity, unknownEntityRefusal } from "../dist/index.js";

const entities = [{ id: "kc" }, { id: "ms" }];
const bill = (number, entityId) => ({ kind: "purchase", number, ...(entityId !== undefined ? { entityId } : {}) });
const order = (number, entityId) => ({ number, entityId });

test("F49: a document saved under an entity the books do not have is refused, and named", () => {
  const before = { invoices: [bill("B-1", "kc")], purchaseOrders: [] };
  assert.equal(unknownEntityRefusal(before, { ...before, invoices: [...before.invoices, bill("B-2", "ms"), bill("B-3")] }, entities), null);
  assert.match(unknownEntityRefusal(before, { ...before, invoices: [bill("B-1", "kc"), bill("B-2", "all")] }, entities), /B-2/);
  assert.match(unknownEntityRefusal(before, { ...before, invoices: [bill("B-1", "all")] }, entities), /B-1/);
  assert.match(unknownEntityRefusal(before, { ...before, purchaseOrders: [order("PO-1", "all")] }, entities), /PO-1/);
});

test("F49: one already saved that way is listed, and can still be changed and put right", () => {
  const before = { invoices: [bill("B-1", "all")], purchaseOrders: [order("PO-1", "all")] };
  const lost = documentsOfUnknownEntity(before, entities);
  assert.deepEqual([lost.invoices.length, lost.purchaseOrders.length], [1, 1]);
  assert.equal(unknownEntityRefusal(before, { ...before, invoices: [{ ...bill("B-1", "all"), status: "Voided" }] }, entities), null);
  assert.equal(unknownEntityRefusal(before, { invoices: [bill("B-1", "kc")], purchaseOrders: [order("PO-1", "ms")] }, entities), null);
});
