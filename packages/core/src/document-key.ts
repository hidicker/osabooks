import { contactKey } from "./contacts.js";
import type { Invoice, InvoiceKind } from "./invoices.js";

/**
 * Which document a reference means: its kind and its id together.
 *
 * A document's number is unique only within its kind. Sales are numbered by
 * the business, and a bill carries the *supplier's* own number, so after a
 * move from Xero a sale `INV-0012` and a bill `INV-0012` from a supplier who
 * also uses Xero is the ordinary case, not an edge one. Anything that finds a
 * document by its number alone finds whichever of the two came last: the
 * sale's balance disappeared from receivables, and a customer's receipt was
 * posted to Accounts Payable.
 *
 * Nor is it unique within bills: two suppliers may each send a bill "1001"
 * (F64), and a number can be corrected after the document is posted. So each
 * document has an id of its own, which never changes. A document's id is the
 * number it was first saved under, unless another document has that id
 * already. Books saved before ids therefore hold the same keys they always
 * did: nothing stored is rewritten, neither a posted entry (Principle P2) nor
 * a match in a locked period (P6).
 *
 * So documents are found by this key, never by a bare number. It is a type of
 * its own so the compiler, not a reviewer, finds a lookup that forgot the kind:
 * a `Map<DocumentKey, …>` will not take a plain string.
 */
export type DocumentKey = string & { readonly __documentKey: unique symbol };

const KINDS: readonly InvoiceKind[] = ["sales", "purchase"];

/** What names one document: pass the whole document, or its id is missed. */
export type DocumentIdentity = Pick<Invoice, "kind" | "number" | "id">;

/** A document's id within its kind: its own, or the number it was saved under. */
export function documentId(document: Pick<Invoice, "number" | "id">): string {
  return document.id ?? document.number;
}

export function documentKey(document: DocumentIdentity): DocumentKey {
  return `${document.kind}:${documentId(document)}` as DocumentKey;
}

/** The same supplier: by contact record where both have one, or by name. */
function sameSupplier(a: Pick<Invoice, "contact" | "contactId">, b: Pick<Invoice, "contact" | "contactId">): boolean {
  return (a.contactId !== undefined && a.contactId === b.contactId) || contactKey(a.contact) === contactKey(b.contact);
}

type Numbered = Pick<Invoice, "kind" | "number" | "contact" | "contactId">;

/**
 * Whether two documents may not both have their numbers. Sales are numbered by
 * the business, so a number is used once; a bill's is its supplier's, used once
 * by each of them. The same supplier's number in other letters is the same bill.
 */
export function sharesNumber(a: Numbered, b: Numbered): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "sales") return a.number === b.number;
  return a.number.trim().toLowerCase() === b.number.trim().toLowerCase() && sameSupplier(a, b);
}

/** The id a new document needs of its own, or undefined where its number will do. */
export function newDocumentId(document: Pick<Invoice, "kind" | "number">, others: Iterable<DocumentIdentity>): string | undefined {
  const taken = new Set<string>();
  for (const other of others) if (other.kind === document.kind) taken.add(documentId(other));
  if (!taken.has(document.number)) return undefined;
  let n = 2;
  while (taken.has(`${document.number}~${n}`)) n += 1;
  return `${document.number}~${n}`;
}

const withId = (document: Invoice, id: string | undefined): Invoice => {
  const { id: _was, ...rest } = document;
  return id === undefined || id === document.number ? rest : { ...rest, id };
};

/** A document new to the books, with an id no other there has. */
export function withDocumentId(document: Invoice, others: Iterable<DocumentIdentity>): Invoice {
  return withId(document, newDocumentId(document, others));
}

/**
 * Documents read from another system, each keeping the id of the one it
 * replaces, so what is matched to it stays matched, and the rest given ids of
 * their own. An import once wrote a bill number shared by two suppliers with
 * its date beside it, "1001/2026-09-17": that is the same bill.
 */
export function withHeldIds(read: readonly Invoice[], replaced: readonly Invoice[], kept: readonly Invoice[] = []): Invoice[] {
  const left = new Set(replaced);
  const take = (fits: (held: Invoice) => boolean): Invoice | undefined => {
    for (const held of left) {
      if (!fits(held)) continue;
      left.delete(held);
      return held;
    }
    return undefined;
  };
  const found = new Map<Invoice, Invoice>();
  for (const one of read) {
    const was = take((h) => sharesNumber(h, one));
    if (was !== undefined) found.set(one, was);
  }
  for (const one of read) {
    if (found.has(one)) continue;
    const was = take(
      (h) =>
        h.kind === one.kind &&
        h.issued === one.issued &&
        ((h.number === `${one.number}/${one.issued}` && sameSupplier(h, one)) || (h.number === one.number && h.total === one.total)),
    );
    if (was !== undefined) found.set(one, was);
  }
  const taken: DocumentIdentity[] = [...kept, ...found.values()];
  return read.map((one) => {
    const was = found.get(one);
    if (was !== undefined) return withId(one, documentId(was));
    const made = withDocumentId(one, taken);
    taken.push(made);
    return made;
  });
}

/** The kind and id in a key, or null for a reference written before keys: a bare number. */
export function splitDocumentKey(ref: string): { kind: InvoiceKind; id: string } | null {
  const colon = ref.indexOf(":");
  if (colon < 0) return null;
  const kind = ref.slice(0, colon) as InvoiceKind;
  return KINDS.includes(kind) ? { kind, id: ref.slice(colon + 1) } : null;
}

/**
 * The number a reference names, for showing it: the document's as it is now,
 * or, where it is not among these, the one the reference was made from.
 */
export function documentNumberOf(ref: string, documents: readonly Invoice[]): string {
  const found = documents.find((d) => documentKey(d) === ref) ?? documents.find((d) => documentId(d) === ref);
  return found?.number ?? splitDocumentKey(ref)?.id ?? ref;
}

/**
 * The document another system's payment names by number, for a bank line of
 * this amount. Where two suppliers' bills have the number, the one whose
 * supplier the bank line names, or that is for exactly the amount; undefined
 * where that does not settle it, as a guess would pay the wrong supplier.
 */
export function documentPaidAs(
  number: string,
  documents: readonly Invoice[],
  line: { amount: number; otherParty: string; particulars?: string; extras?: Readonly<Record<string, unknown>> },
): Invoice | undefined {
  const all = documents.filter((d) => d.number === number && settlesInDirection(d, line.amount));
  if (all.length <= 1) return all[0];
  const text = contactKey(`${line.otherParty} ${line.particulars ?? ""} ${String(line.extras?.["description"] ?? "")}`);
  for (const fits of [
    all.filter((d) => contactKey(d.contact) !== "" && text.includes(contactKey(d.contact))),
    all.filter((d) => Math.abs(d.total) === Math.abs(line.amount)),
  ]) if (fits.length === 1) return fits[0];
  return undefined;
}

/** What a link to a document calls it: its number, or its id where another of its kind has that number. */
export function documentLinkName(document: DocumentIdentity, documents: readonly Invoice[]): string {
  const same = documents.filter((d) => d.kind === document.kind && d.number.toLowerCase() === document.number.toLowerCase());
  return same.length > 1 ? documentId(document) : document.number;
}

/** The document a link, a search or a typed number names. */
export function documentNamed(kind: InvoiceKind, name: string, documents: readonly Invoice[]): Invoice | undefined {
  const own = documents.filter((d) => d.kind === kind);
  const wanted = name.toLowerCase();
  const numbered = own.filter((d) => d.number.toLowerCase() === wanted);
  if (numbered.length === 1) return numbered[0];
  return numbered.find((d) => documentId(d) === name) ?? own.find((d) => documentId(d).toLowerCase() === wanted) ?? numbered[0];
}

/**
 * A record kept by document -- credit note to what it credits, say -- read
 * for one document: under its key, or under its bare number as older books
 * wrote it.
 */
export function storedFor<T>(record: Readonly<Record<string, T>>, document: DocumentIdentity): T | undefined {
  return record[documentKey(document)] ?? record[documentId(document)];
}

/**
 * The direction money settles a document in: a receipt (positive) pays a sale
 * or is a supplier's refund against their credit note; a payment (negative)
 * pays a bill or refunds a customer's credit note.
 */
export function settlesInDirection(document: Pick<Invoice, "kind" | "total">, amount: number): boolean {
  const owedToUs = (document.kind === "sales") === (document.total >= 0);
  return amount >= 0 ? owedToUs : !owedToUs;
}

/**
 * The books' documents, found by key, and by the references stored before
 * keys existed.
 *
 * References written now are keys. Books saved earlier hold bare numbers in
 * their bank matches, credit notes, credit allocations and jobs. Those are not
 * rewritten -- a stored match in a locked period changing would be recorded
 * as a change after the lock -- but read here: a bare number, which is the id
 * of whatever was saved under it, used by one
 * document is that document, and one shared by a sale and a bill is decided
 * by `prefer` (the direction of the money, the kind of the credit note it
 * belongs with). One that still cannot be told apart resolves to nothing,
 * which leaves it to be matched again rather than settling the wrong one.
 */
export class DocumentIndex {
  private readonly byKey = new Map<DocumentKey, Invoice>();
  private readonly byId = new Map<string, Invoice[]>();
  private readonly byNumber = new Map<string, Invoice[]>();

  constructor(documents: readonly Invoice[]) {
    for (const document of documents) {
      // Within a kind the last one wins, as it always has: import keeps them unique there.
      this.byKey.set(documentKey(document), document);
      for (const [map, name] of [[this.byId, documentId(document)], [this.byNumber, document.number]] as const) {
        const same = map.get(name) ?? [];
        same.push(document);
        map.set(name, same);
      }
    }
  }

  get(key: DocumentKey): Invoice | undefined {
    return this.byKey.get(key);
  }

  has(key: DocumentKey): boolean {
    return this.byKey.has(key);
  }

  /** The document a stored reference means, key or bare number; undefined when none, or none can be told apart. */
  resolve(ref: string | undefined, prefer?: (document: Invoice) => boolean): Invoice | undefined {
    if (ref === undefined || ref === "") return undefined;
    const split = splitDocumentKey(ref);
    if (split !== null) {
      const found = this.byKey.get(`${split.kind}:${split.id}` as DocumentKey);
      if (found !== undefined) return found;
      // A number that itself begins "sales:" or "purchase:" and was stored bare.
    }
    const candidates = [...new Map((this.byId.get(ref) ?? this.byNumber.get(ref) ?? []).map((d) => [documentKey(d), d])).values()];
    if (candidates.length <= 1) return candidates[0];
    if (prefer === undefined) return undefined;
    const preferred = candidates.filter(prefer);
    return preferred.length === 1 ? preferred[0] : undefined;
  }

  /** The key a stored reference means, as resolve() finds it. */
  resolveKey(ref: string | undefined, prefer?: (document: Invoice) => boolean): DocumentKey | undefined {
    const found = this.resolve(ref, prefer);
    return found === undefined ? undefined : documentKey(found);
  }

  /** Numbers used by more than one kind of document: a sale and a bill sharing a number. */
  sharedNumbers(): string[] {
    return [...this.byNumber.entries()]
      .filter(([, same]) => new Set(same.map((d) => d.kind)).size > 1)
      .map(([number]) => number);
  }
}
