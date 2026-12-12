import type { DocumentKey } from "./document-key.js";
import type { IsoDate } from "./dates.js";
import type { Cents } from "./money.js";
import type { PostedJournal, PostedLine, TaxType } from "./posting.js";
import { activeEntries, toPostedJournal } from "./posted-ledger.js";
import type { FrozenLine, LedgerEntry, PostedPart } from "./posted-ledger.js";

/**
 * Xero-style derived Cash Basis projection from the single Accrual General Ledger (`posted.json`).
 *
 * The persisted GL stays 100% accrual and write-once: invoices and bills post to AR/AP when issued,
 * and bank payments clear AR/AP when settled. At report time, this module projects a balanced set
 * of Cash-basis `PostedJournal` records by:
 *   1. Excluding pure accrual invoice/bill entries (`source === "invoice" | "bill"`).
 *   2. Replacing each AR/AP settlement line on bank entries with prorated Revenue/Expense/GST lines
 *      from the settled invoice(s)/bill(s), dated on the bank settlement date.
 *   3. Preserving direct bank codings, transfers, payroll, and other non-AR/AP entries as-is.
 *
 * Every emitted journal is guaranteed to balance to 0 cents via Hamilton's largest-remainder rounding.
 */

export interface CashBasisDocumentLine {
  accountCode: string;
  accountName: string;
  /** Debit positive, credit negative (matching PostedLine convention). */
  amount: Cents;
  taxType?: TaxType;
  taxBase?: Cents;
  description?: string;
  className?: string;
  jobId?: string;
}

export interface BatchAllocation {
  document: DocumentKey;
  /** Signed amount in the same sign convention as the AR/AP line on the bank entry (or positive magnitude). */
  amount: Cents;
}

export interface UnmatchedSettlement {
  entryId: string;
  sourceRef: string;
  date: IsoDate;
  accountCode: string;
  amount: Cents;
  side: "ar" | "ap";
  document?: DocumentKey;
  reason: "no-assignment" | "document-not-found" | "zero-control-total";
}

export interface CashBasisFallbackAccount {
  code: string;
  name: string;
}

export interface CashBasisOptions {
  /**
   * Map from bank transaction ID (or split part ID `"txId:1"`, `"txId:2"`) to the settled `DocumentKey`.
   * Matches the output of `invoiceAssignments()`.
   */
  assignments?: ReadonlyMap<string, DocumentKey>;
  /**
   * Optional multi-invoice batch allocations keyed by bank transaction ID (when one unsplit bank
   * line settles several invoices/bills).
   */
  batchAllocations?: ReadonlyMap<string, readonly BatchAllocation[]>;
  /**
   * Credit notes linked to an original invoice/bill (`creditNoteKey -> targetDocumentKey`).
   * Netted into the target document's counter-lines when the net balance is non-zero.
   */
  creditNotes?: Readonly<Record<string, string>>;
  /**
   * Optional line breakdowns for pre-OsaBooks opening invoices/bills whose original accrual entry
   * does not exist in `posted`. Each array's amounts must sum to the negative of the document's
   * AR/AP total (debit positive, credit negative).
   */
  openingDocuments?: ReadonlyMap<DocumentKey, readonly CashBasisDocumentLine[]>;
  /**
   * Optional fallback accounts when a bank AR/AP settlement cannot be matched to an invoice/bill
   * in `posted` or `openingDocuments`. When omitted, the AR/AP line is left intact so the journal
   * remains balanced, and the item is listed in `unmatched`.
   */
  unmatchedFallback?: {
    sales?: CashBasisFallbackAccount;
    purchases?: CashBasisFallbackAccount;
  };
  /** Explicit AR account codes (in addition to `accountType === "accounts receivable"`). */
  arCodes?: ReadonlySet<string>;
  /** Explicit AP account codes (in addition to `accountType === "accounts payable"`). */
  apCodes?: ReadonlySet<string>;
  /**
   * Whether to include non-cash adjustment entries (manual journals, depreciation, disposals,
   * FX revaluation, stock adjustments). Defaults to `true` (matching Xero's Cash P&L).
   */
  includeNonCashAdjustments?: boolean;
}

export interface CashBasisResult {
  journals: PostedJournal[];
  unmatched: UnmatchedSettlement[];
  /** Number of accrual invoice/bill entries excluded from Cash basis. */
  excludedAccrualCount: number;
  /** Number of bank AR/AP settlement lines expanded into prorated cash lines. */
  proratedSettlementCount: number;
}

interface DocumentProfile {
  document: DocumentKey;
  side: "ar" | "ap";
  /** Sum of AR/AP lines on the document (positive for sales invoice, negative for purchase bill). */
  controlTotal: Cents;
  /** Non-AR/AP lines whose amounts sum to `-controlTotal`. */
  counterLines: CashBasisDocumentLine[];
}

function isArLine(line: FrozenLine, arCodes?: ReadonlySet<string>): boolean {
  if (arCodes?.has(line.accountCode)) return true;
  const t = line.accountType.trim().toLowerCase();
  return t === "accounts receivable" || t === "receivable" || t === "debtors";
}

function isApLine(line: FrozenLine, apCodes?: ReadonlySet<string>): boolean {
  if (apCodes?.has(line.accountCode)) return true;
  const t = line.accountType.trim().toLowerCase();
  return t === "accounts payable" || t === "payable" || t === "creditors";
}

function controlSideOf(line: FrozenLine, options: CashBasisOptions): "ar" | "ap" | null {
  if (isArLine(line, options.arCodes)) return "ar";
  if (isApLine(line, options.apCodes)) return "ap";
  return null;
}

/**
 * Prorate `weights` (integer cents) so the rounded outputs sum to `targetTotal` exactly.
 * Uses Hamilton's largest-remainder method for deterministic, cent-exact double-entry balance.
 */
export function prorateCents(weights: readonly Cents[], targetTotal: Cents): Cents[] {
  if (weights.length === 0) return [];
  const weightSum = weights.reduce((s, w) => s + w, 0);
  if (weightSum === 0 || targetTotal === 0) return weights.map(() => 0);

  const exact = weights.map((w) => (w * targetTotal) / weightSum);
  const floored = exact.map((v) => Math.trunc(v));
  let remainder = targetTotal - floored.reduce((s, v) => s + v, 0);

  if (remainder !== 0) {
    const step = remainder > 0 ? 1 : -1;
    const indices = exact
      .map((v, i) => ({
        i,
        // Distance toward the next integer in `step` direction
        frac: step > 0 ? v - floored[i]! : floored[i]! - v,
        absWeight: Math.abs(weights[i]!),
      }))
      .sort((a, b) => b.frac - a.frac || b.absWeight - a.absWeight || a.i - b.i);

    let k = 0;
    while (remainder !== 0 && indices.length > 0) {
      const idx = indices[k % indices.length]!.i;
      floored[idx] = floored[idx]! + step;
      remainder -= step;
      k += 1;
    }
  }
  return floored;
}

/**
 * A payment of an invoice or bill made outside the bank (bills.ts `paidOutside`): posted with
 * the document's source, on the payments basis, and settling its AR/AP line.
 */
function isOutsidePayment(entry: LedgerEntry, options: CashBasisOptions): boolean {
  return (
    (entry.source === "invoice" || entry.source === "bill") &&
    entry.taxBasis === "payments" &&
    entry.lines.some((l) => controlSideOf(l, options) !== null)
  );
}

function documentKeyOfEntry(entry: LedgerEntry): DocumentKey | undefined {
  if (entry.document !== undefined) return entry.document;
  if (entry.sourceRef.startsWith("doc:")) {
    return entry.sourceRef.slice(4) as DocumentKey;
  }
  return undefined;
}

function buildDocumentProfiles(
  entries: readonly LedgerEntry[],
  options: CashBasisOptions,
): Map<DocumentKey, DocumentProfile> {
  const raw = new Map<DocumentKey, DocumentProfile>();

  for (const entry of entries) {
    if (entry.source !== "invoice" && entry.source !== "bill") continue;
    // A payment of the document made outside the bank is a settlement of it, not part of it.
    if (isOutsidePayment(entry, options)) continue;
    const docKey = documentKeyOfEntry(entry);
    if (docKey === undefined) continue;

    let controlTotal = 0;
    let side: "ar" | "ap" | null = null;
    const counterLines: CashBasisDocumentLine[] = [];

    for (const line of entry.lines) {
      const lineSide = controlSideOf(line, options);
      if (lineSide !== null) {
        controlTotal += line.amount;
        if (side === null) side = lineSide;
      } else {
        counterLines.push({
          accountCode: line.accountCode,
          accountName: line.accountName,
          amount: line.amount,
          taxType: line.taxType,
          ...(line.taxBase !== undefined ? { taxBase: line.taxBase } : {}),
          description: line.description,
          ...(line.className !== undefined ? { className: line.className } : {}),
          ...(line.jobId !== undefined ? { jobId: line.jobId } : {}),
        });
      }
    }

    if (side === null || counterLines.length === 0) continue;

    const existing = raw.get(docKey);
    if (existing !== undefined) {
      existing.controlTotal += controlTotal;
      existing.counterLines.push(...counterLines);
    } else {
      raw.set(docKey, { document: docKey, side, controlTotal, counterLines });
    }
  }

  // Add pre-OsaBooks opening documents when not already present in posted entries
  if (options.openingDocuments !== undefined) {
    for (const [docKey, lines] of options.openingDocuments) {
      if (raw.has(docKey) || lines.length === 0) continue;
      const counterSum = lines.reduce((s, l) => s + l.amount, 0);
      if (counterSum === 0) continue;
      const side: "ar" | "ap" = docKey.startsWith("purchase:") ? "ap" : "ar";
      raw.set(docKey, {
        document: docKey,
        side,
        controlTotal: -counterSum,
        counterLines: [...lines],
      });
    }
  }

  // Net linked credit notes into their target invoice/bill (while keeping the credit note's own
  // profile intact in case a cash refund settles the credit note directly).
  if (options.creditNotes !== undefined) {
    for (const [cnKey, targetKey] of Object.entries(options.creditNotes)) {
      const cn = raw.get(cnKey as DocumentKey);
      const target = raw.get(targetKey as DocumentKey);
      if (cn === undefined || target === undefined) continue;
      if (target.controlTotal + cn.controlTotal === 0) continue;
      target.controlTotal += cn.controlTotal;
      target.counterLines.push(...cn.counterLines);
    }
  }

  return raw;
}

function prorateProfileLines(
  profile: DocumentProfile,
  targetAmount: Cents,
  fallbackDescription: string,
): PostedLine[] {
  const weights = profile.counterLines.map((l) => l.amount);
  const proratedAmounts = prorateCents(weights, targetAmount);
  const weightSum = weights.reduce((s, w) => s + w, 0);
  const ratio = weightSum !== 0 ? targetAmount / weightSum : 0;

  return profile.counterLines
    .map((line, i): PostedLine | null => {
      const amt = proratedAmounts[i]!;
      if (amt === 0) return null;
      const proratedTaxBase =
        line.taxBase !== undefined ? Math.round(line.taxBase * ratio) : undefined;
      return {
        accountCode: line.accountCode,
        accountName: line.accountName,
        amount: amt,
        taxType: line.taxType ?? "NONE",
        ...(proratedTaxBase !== undefined ? { taxBase: proratedTaxBase } : {}),
        description: line.description || fallbackDescription,
        ...(line.className !== undefined ? { className: line.className } : {}),
        ...(line.jobId !== undefined ? { jobId: line.jobId } : {}),
      };
    })
    .filter((l): l is PostedLine => l !== null);
}

const NON_CASH_SOURCES = new Set([
  "manual",
  "depreciation",
  "disposal",
  "fx_revaluation",
  "stock",
]);

/**
 * Project a Cash-basis `PostedJournal[]` view from the single Accrual `PostedPart`.
 * Pure and read-only — never mutates `posted`.
 */
export function cashBasisFromPosted(
  posted: PostedPart,
  options: CashBasisOptions = {},
): CashBasisResult {
  const entries = activeEntries(posted);
  const profiles = buildDocumentProfiles(entries, options);
  const includeNonCash = options.includeNonCashAdjustments ?? true;

  // Pre-group split-part assignments (`txId:part -> docKey`) by base txId so out-of-order seq
  // commits (e.g. part 2 committed before part 1) still resolve deterministically.
  const splitAssignmentsByTx = new Map<string, { partKey: string; docKey: DocumentKey }[]>();
  if (options.assignments !== undefined) {
    for (const [key, docKey] of options.assignments) {
      const colon = key.lastIndexOf(":");
      if (colon > 0 && /^\d+$/.test(key.slice(colon + 1))) {
        const base = key.slice(0, colon);
        const list = splitAssignmentsByTx.get(base) ?? [];
        list.push({ partKey: key, docKey });
        splitAssignmentsByTx.set(base, list);
      }
    }
  }
  const usedSplitAssignments = new Set<string>();

  const pickSplitAssignment = (
    baseTxId: string,
    partIndex: number | undefined,
    lineAmount: Cents,
    side: "ar" | "ap",
  ): DocumentKey | undefined => {
    const candidates = splitAssignmentsByTx.get(baseTxId);
    if (candidates === undefined || candidates.length === 0) return undefined;
    const remaining = candidates.filter((c) => !usedSplitAssignments.has(c.partKey));
    if (remaining.length === 0) return undefined;

    // 1. Exact part index match when its side & magnitude match (or it's the only candidate)
    if (partIndex !== undefined) {
      const exactKey = `${baseTxId}:${partIndex}`;
      const exact = remaining.find((c) => c.partKey === exactKey);
      if (exact !== undefined) {
        const prof = profiles.get(exact.docKey);
        if (remaining.length === 1 || prof === undefined || Math.abs(prof.controlTotal) === Math.abs(lineAmount)) {
          usedSplitAssignments.add(exact.partKey);
          return exact.docKey;
        }
      }
    }

    // 2. Match by exact document controlTotal magnitude & side (handles out-of-order seq commits)
    const byAmount = remaining.find((c) => {
      const prof = profiles.get(c.docKey);
      return prof !== undefined && prof.side === side && Math.abs(prof.controlTotal) === Math.abs(lineAmount);
    });
    if (byAmount !== undefined) {
      usedSplitAssignments.add(byAmount.partKey);
      return byAmount.docKey;
    }

    // 3. Single remaining split assignment of matching side (e.g. part-payment on a split line)
    const sameSide = remaining.filter((c) => {
      const prof = profiles.get(c.docKey);
      return prof === undefined || prof.side === side;
    });
    if (sameSide.length === 1) {
      usedSplitAssignments.add(sameSide[0]!.partKey);
      return sameSide[0]!.docKey;
    }

    // 4. Fallback to exact part index if present
    if (partIndex !== undefined) {
      const exactKey = `${baseTxId}:${partIndex}`;
      const exact = remaining.find((c) => c.partKey === exactKey);
      if (exact !== undefined) {
        usedSplitAssignments.add(exact.partKey);
        return exact.docKey;
      }
    }
    return undefined;
  };

  // Count how many active bank entries share each tx:<id> sourceRef (for split part disambiguation)
  const bankRefCounts = new Map<string, number>();
  for (const entry of entries) {
    if (entry.source === "bank" && entry.sourceRef.startsWith("tx:")) {
      bankRefCounts.set(entry.sourceRef, (bankRefCounts.get(entry.sourceRef) ?? 0) + 1);
    }
  }
  const bankRefSeen = new Map<string, number>();

  const journals: PostedJournal[] = [];
  const unmatched: UnmatchedSettlement[] = [];
  let excludedAccrualCount = 0;
  let proratedSettlementCount = 0;

  for (const entry of entries) {
    // 1. Exclude accrual invoice & bill entries (their lines are recognised when settled by cash).
    // A payment made outside the bank (cash, an offset, paid by an owner) is posted with the
    // document's source but on the payments basis: it is a settlement, recognised as a bank one is.
    const outsidePayment = isOutsidePayment(entry, options);
    if ((entry.source === "invoice" || entry.source === "bill") && !outsidePayment) {
      excludedAccrualCount += 1;
      continue;
    }

    // 2. Optionally exclude non-cash adjustment entries
    if (!includeNonCash && NON_CASH_SOURCES.has(entry.source)) {
      continue;
    }

    // Track split-part index for bank entries sharing sourceRef = "tx:<id>"
    let txId: string | undefined;
    let splitPartIndex: number | undefined;
    if (entry.source === "bank" && entry.sourceRef.startsWith("tx:")) {
      txId = entry.sourceRef.slice(3);
      const seen = (bankRefSeen.get(entry.sourceRef) ?? 0) + 1;
      bankRefSeen.set(entry.sourceRef, seen);
      if ((bankRefCounts.get(entry.sourceRef) ?? 0) > 1) {
        splitPartIndex = seen;
      }
    }

    // 3. Non-bank entries or bank entries with no AR/AP line pass through unchanged
    const hasControlLine = entry.lines.some((l) => controlSideOf(l, options) !== null);
    if ((entry.source !== "bank" && !outsidePayment) || !hasControlLine) {
      journals.push(toPostedJournal(entry));
      continue;
    }

    // 4. Bank settlement entry: replace AR/AP control lines with prorated document lines
    const outLines: PostedLine[] = [];
    for (const line of entry.lines) {
      const side = controlSideOf(line, options);
      if (side === null) {
        outLines.push({
          accountCode: line.accountCode,
          accountName: line.accountName,
          amount: line.amount,
          taxType: line.taxType,
          ...(line.taxBase !== undefined ? { taxBase: line.taxBase } : {}),
          description: line.description,
          ...(line.className !== undefined ? { className: line.className } : {}),
          ...(line.jobId !== undefined ? { jobId: line.jobId } : {}),
          ...(line.fx !== undefined ? { fx: line.fx } : {}),
        });
        continue;
      }

      // Check multi-invoice batch allocations first (for unsplit bank lines)
      const batch = txId !== undefined && splitPartIndex === undefined
        ? options.batchAllocations?.get(txId)
        : undefined;

      if (batch !== undefined && batch.length > 0) {
        let allocatedSum = 0;
        const sign = line.amount < 0 ? -1 : 1;
        for (const alloc of batch) {
          // Normalise allocation amount to the same sign as the AR/AP line
          const signedAlloc = Math.abs(alloc.amount) * sign;
          const profile = profiles.get(alloc.document);
          if (profile === undefined) {
            unmatched.push({
              entryId: entry.id,
              sourceRef: entry.sourceRef,
              date: entry.date,
              accountCode: line.accountCode,
              amount: signedAlloc,
              side,
              document: alloc.document,
              reason: "document-not-found",
            });
            continue;
          }
          if (profile.controlTotal === 0) {
            unmatched.push({
              entryId: entry.id,
              sourceRef: entry.sourceRef,
              date: entry.date,
              accountCode: line.accountCode,
              amount: signedAlloc,
              side,
              document: alloc.document,
              reason: "zero-control-total",
            });
            continue;
          }
          outLines.push(...prorateProfileLines(profile, signedAlloc, line.description));
          allocatedSum += signedAlloc;
          proratedSettlementCount += 1;
        }
        // Preserve any unallocated remainder (e.g. overpayment or missing document) so journal balances
        const remainder = line.amount - allocatedSum;
        if (remainder !== 0) {
          const fb = side === "ar" ? options.unmatchedFallback?.sales : options.unmatchedFallback?.purchases;
          outLines.push({
            accountCode: fb?.code ?? line.accountCode,
            accountName: fb?.name ?? line.accountName,
            amount: remainder,
            taxType: line.taxType,
            description: line.description,
          });
        }
        continue;
      }

      // Single document assignment lookup:
      // 1) entry.document, 2) split assignment (handles out-of-order seq), 3) whole key "txId"
      const docKey: DocumentKey | undefined =
        entry.document ??
        (txId !== undefined ? pickSplitAssignment(txId, splitPartIndex, line.amount, side) : undefined) ??
        (txId !== undefined ? options.assignments?.get(txId) : undefined);

      if (docKey === undefined) {
        unmatched.push({
          entryId: entry.id,
          sourceRef: entry.sourceRef,
          date: entry.date,
          accountCode: line.accountCode,
          amount: line.amount,
          side,
          reason: "no-assignment",
        });
        const fb = side === "ar" ? options.unmatchedFallback?.sales : options.unmatchedFallback?.purchases;
        outLines.push({
          accountCode: fb?.code ?? line.accountCode,
          accountName: fb?.name ?? line.accountName,
          amount: line.amount,
          taxType: line.taxType,
          description: line.description,
        });
        continue;
      }

      const profile = profiles.get(docKey);
      if (profile === undefined || profile.controlTotal === 0) {
        unmatched.push({
          entryId: entry.id,
          sourceRef: entry.sourceRef,
          date: entry.date,
          accountCode: line.accountCode,
          amount: line.amount,
          side,
          document: docKey,
          reason: profile === undefined ? "document-not-found" : "zero-control-total",
        });
        const fb = side === "ar" ? options.unmatchedFallback?.sales : options.unmatchedFallback?.purchases;
        outLines.push({
          accountCode: fb?.code ?? line.accountCode,
          accountName: fb?.name ?? line.accountName,
          amount: line.amount,
          taxType: line.taxType,
          description: line.description,
        });
        continue;
      }

      outLines.push(...prorateProfileLines(profile, line.amount, line.description));
      proratedSettlementCount += 1;
    }

    journals.push({
      transactionId: entry.sourceRef,
      date: entry.date,
      narration: entry.narration,
      source: entry.source,
      taxBasis: "payments",
      ...(entry.document !== undefined ? { document: entry.document } : {}),
      lines: outLines,
    });
  }

  return {
    journals,
    unmatched,
    excludedAccrualCount,
    proratedSettlementCount,
  };
}
