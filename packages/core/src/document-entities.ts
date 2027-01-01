import { documentKey } from "./document-key.js";
import type { Entity } from "./entities.js";
import type { Invoice } from "./invoices.js";
import type { PurchaseOrder } from "./purchase-orders.js";

/**
 * Invoices, bills and orders that name an entity the books do not have.
 *
 * Such a document belongs to nobody: no entity's page lists it, no entity's
 * return holds it, and a bill cannot be approved. A page that had lost track of
 * which entity was chosen saved documents under one called "all". New ones
 * are refused; those already saved are listed for a person to say whose they
 * are, never given an entity by guess.
 */

/** The documents of the books, as far as whose they are is concerned. */
export interface EntityDocuments {
  invoices?: readonly Invoice[];
  purchaseOrders?: readonly PurchaseOrder[];
}

export interface UnplacedDocuments {
  invoices: Invoice[];
  purchaseOrders: PurchaseOrder[];
}

/** The documents whose entity is not one of these. One that names none is whose its accounts say. */
export function documentsOfUnknownEntity(books: EntityDocuments, entities: readonly Pick<Entity, "id">[]): UnplacedDocuments {
  const known = new Set(entities.map((e) => e.id));
  const lost = (d: { entityId?: string }): boolean => d.entityId !== undefined && !known.has(d.entityId);
  return {
    invoices: (books.invoices ?? []).filter(lost),
    purchaseOrders: (books.purchaseOrders ?? []).filter(lost),
  };
}

/**
 * Why a save is refused: a document new to the books, or moved, names an
 * entity they do not have. One that was already so may still be changed in
 * other ways -- voided, or given its entity -- so it is not held against it.
 */
export function unknownEntityRefusal(
  before: EntityDocuments,
  after: EntityDocuments,
  entities: readonly Pick<Entity, "id">[],
): string | null {
  const now = documentsOfUnknownEntity(after, entities);
  if (now.invoices.length + now.purchaseOrders.length === 0) return null;
  const was = new Map<string, string | undefined>([
    ...(before.invoices ?? []).map((d) => [documentKey(d) as string, d.entityId] as const),
    ...(before.purchaseOrders ?? []).map((d) => [`order:${d.number}`, d.entityId] as const),
  ]);
  const made = [
    ...now.invoices.map((d) => ({ key: documentKey(d) as string, number: d.number, entityId: d.entityId })),
    ...now.purchaseOrders.map((d) => ({ key: `order:${d.number}`, number: d.number, entityId: d.entityId })),
  ].find((d) => was.get(d.key) !== d.entityId);
  return made === undefined
    ? null
    : `${made.number} names an entity these books do not have. Choose whose it is at the top of the page, then save it again.`;
}
