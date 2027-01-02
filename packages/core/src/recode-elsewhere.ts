import type { Cents } from "./money.js";
import type { Invoice } from "./invoices.js";
import type { RecurringInvoice } from "./recurring-invoices.js";
import type { Item } from "./items.js";
import type { Contact } from "./contacts.js";
import type { OpeningBalances } from "./balance-sheet.js";
import type { Prepayment, VehicleUse } from "./year-end-adjustments.js";
import type { PurchaseOrder } from "./purchase-orders.js";
import type { CustomerPrepayment } from "./prepayments-received.js";
import type { FixedAsset } from "./assets.js";
import type { SalesTaxRate } from "./us-sales-tax.js";
import type { StockAdjustment } from "./stock.js";
import type { Tenancy } from "./rent-tracker.js";
import { splitAccountLabel } from "./chart-codes.js";

/**
 * The account a renamed or merged account was, carried everywhere that keeps
 * it by its code rather than by its coding label.
 *
 * Codings, splits, rules and journals name an account by its label and are
 * moved by renameAccount. Documents, products, budgets, opening balances, the
 * year-end adjustments and payroll keep the bare chart code -- or the name,
 * for an account with no code -- so a change of name alone leaves them right,
 * and a change of code orphaned them: an invoice line posting to a code no
 * account holds, a budget and an opening balance under a key nothing reads.
 *
 * The stores have the names the kept books give them, so the books can be
 * handed over whole. A new store that keeps a code is added here, and is then
 * carried wherever an account is renamed, merged or given a suffix.
 *
 * Merging adds what both accounts held where an amount is kept by account
 * (opening balances, budgets), because the two are one account from now on.
 */

/** A pay item's account, wherever payroll keeps one. */
interface WithAccount {
  account?: string | undefined;
}

/** Payroll as these books keep it: only the parts that name accounts are read. */
export interface PayrollAccountsHeld {
  accounts?: Record<string, string | undefined> | undefined;
  employees?: readonly { allowances?: readonly WithAccount[] | undefined; reimbursements?: readonly WithAccount[] | undefined; deductions?: readonly WithAccount[] | undefined }[];
  payRuns?: readonly { lines: readonly { allowances?: readonly WithAccount[] | undefined; reimbursements?: readonly WithAccount[] | undefined; deductions?: readonly WithAccount[] | undefined }[] }[];
}

/** What somebody said an account is on a tax return, by the account's code. */
interface SaidByAccount {
  classes?: Readonly<Record<string, unknown>> | undefined;
  placements?: Readonly<Record<string, unknown>> | undefined;
  placementsOfBalances?: Readonly<Record<string, unknown>> | undefined;
  shares?: Readonly<Record<string, unknown>> | undefined;
}

export interface CodeKeptStores {
  invoices?: readonly Invoice[] | undefined;
  recurring?: readonly RecurringInvoice[] | undefined;
  items?: readonly Item[] | undefined;
  contacts?: readonly Contact[] | undefined;
  openingBalances?: OpeningBalances | undefined;
  budgets?: Readonly<Record<string, Readonly<Record<string, number>>>> | undefined;
  vehicleUse?: readonly VehicleUse[] | undefined;
  prepayments?: readonly Prepayment[] | undefined;
  payroll?: PayrollAccountsHeld | undefined;
  purchaseOrders?: readonly PurchaseOrder[] | undefined;
  /** Year, then account, then twelve months. */
  monthlyBudgets?: Readonly<Record<string, Readonly<Record<string, readonly number[]>>>> | undefined;
  customerPrepayments?: readonly CustomerPrepayment[] | undefined;
  assets?: readonly FixedAsset[] | undefined;
  salesTaxRates?: readonly SalesTaxRate[] | undefined;
  stockAdjustments?: readonly StockAdjustment[] | undefined;
  tenancies?: readonly Tenancy[] | undefined;
  /** Australia's and the United States' payroll: the account each part of a pay run posts to. */
  auPayroll?: { accounts?: Readonly<Record<string, string | undefined>> | undefined } | undefined;
  usPayroll?: { accounts?: Readonly<Record<string, string | undefined>> | undefined } | undefined;
  settings?: { assetExpense?: Readonly<Record<string, string>> | undefined } | undefined;
  tier4Lines?: Readonly<Record<string, unknown>> | undefined;
  ir4Returns?: Readonly<Record<string, SaidByAccount>> | undefined;
  ir7Returns?: Readonly<Record<string, SaidByAccount>> | undefined;
  ir9Returns?: Readonly<Record<string, SaidByAccount>> | undefined;
  trustReturns?: Readonly<Record<string, SaidByAccount>> | undefined;
}

/** The key such stores use for an account: its code, or its name where it has none. */
export function accountKeyOf(account: { code: string; name: string }): string {
  return account.code.trim() !== "" ? account.code.trim() : account.name.trim();
}

/**
 * Carry `from`'s key to `to`'s through every store that keeps the bare code.
 * Returns the stores changed (others as given) and how many references moved.
 * Never edits what it was given.
 */
export function recodeElsewhere<S extends CodeKeptStores>(
  given: S,
  from: { code: string; name: string },
  to: { code: string; name: string },
): { stores: S; moved: number } {
  const stores: CodeKeptStores = given;
  const was = accountKeyOf(from);
  const now = accountKeyOf(to);
  if (was === now || was === "") return { stores: given, moved: 0 };
  let moved = 0;
  const same = (value: string | undefined): boolean => {
    const text = (value ?? "").trim();
    if (text === "") return false;
    if (text === was) return true;
    // A label kept where a code is expected: "Bank Fees - 404".
    const { code, name } = splitAccountLabel(text);
    return from.code.trim() !== "" ? code === from.code.trim() : code === "" && name.toLowerCase() === from.name.trim().toLowerCase();
  };
  const swap = (value: string): string => {
    if (!same(value)) return value;
    moved += 1;
    return now;
  };
  /** The fields of one thing that each hold an account's code. */
  const swapIn = <T extends object, K extends keyof T>(one: T, fields: readonly K[]): T => {
    const held = fields.filter((f) => typeof one[f] === "string" && same(one[f] as string));
    return held.length === 0 ? one : { ...one, ...Object.fromEntries(held.map((f) => [f, swap(one[f] as string)])) };
  };
  const items = <T extends WithAccount>(list: readonly T[] | undefined): T[] | undefined =>
    list?.map((one) => (one.account !== undefined && same(one.account) ? { ...one, account: swap(one.account) } : one));
  const sumInto = (record: Readonly<Record<string, number>>): Record<string, number> => {
    if (record[was] === undefined) return { ...record };
    const out = { ...record };
    out[now] = (out[now] ?? 0) + (out[was] ?? 0);
    delete out[was];
    moved += 1;
    return out;
  };

  /** A record with one entry to an account; where both had one, the account moved into keeps its own. */
  const rekey = <T>(record: Readonly<Record<string, T>>): Record<string, T> => {
    if (!Object.hasOwn(record, was)) return record;
    const { [was]: held, ...rest } = record;
    moved += 1;
    return (Object.hasOwn(rest, now) ? rest : { ...rest, [now]: held }) as Record<string, T>;
  };
  /** US payroll keeps its accounts as a journal line names them ("Wages - 6180"), and a label stays one. */
  const swapLabel = (value: string): string => {
    const labelled = value.trim() !== was && to.code.trim() !== "" && same(value);
    const next = swap(value);
    return labelled ? `${to.name.trim()} - ${next}` : next;
  };
  const roles = (accounts: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> =>
    Object.fromEntries(Object.entries(accounts).map(([role, code]) => [role, code === undefined ? code : swapLabel(code)]));
  const returns = <R extends SaidByAccount>(byYear: Readonly<Record<string, R>>): Record<string, R> =>
    Object.fromEntries(
      Object.entries(byYear).map(([year, said]) => {
        const next = { ...said };
        for (const part of ["classes", "placements", "placementsOfBalances", "shares"] as const) {
          const held = said[part];
          if (held !== undefined) next[part] = rekey(held);
        }
        return [year, next];
      }),
    );

  const out: CodeKeptStores = { ...stores };
  if (stores.invoices !== undefined) {
    out.invoices = stores.invoices.map((invoice) => {
      const touches =
        invoice.lines.some((l) => same(l.accountCode) || same(l.taxAccount)) || (invoice.paidOutside ?? []).some((p) => same(p.accountCode));
      if (!touches) return invoice;
      return {
        ...invoice,
        lines: invoice.lines.map((l) => ({
          ...l,
          accountCode: swap(l.accountCode),
          ...(l.taxAccount !== undefined ? { taxAccount: swap(l.taxAccount) } : {}),
        })),
        ...(invoice.paidOutside !== undefined ? { paidOutside: invoice.paidOutside.map((p) => ({ ...p, accountCode: swap(p.accountCode) })) } : {}),
      };
    });
  }
  if (stores.recurring !== undefined) {
    out.recurring = stores.recurring.map((r) =>
      r.lines.some((l) => same(l.accountCode)) ? { ...r, lines: r.lines.map((l) => ({ ...l, accountCode: swap(l.accountCode) })) } : r,
    );
  }
  if (stores.items !== undefined) {
    out.items = stores.items.map((i) => swapIn(i, ["accountCode", "purchaseAccountCode", "inventoryAccountCode", "cogsAccountCode"]));
  }
  if (stores.contacts !== undefined) {
    out.contacts = stores.contacts.map((c) =>
      c.defaultAccount !== undefined && same(c.defaultAccount) ? { ...c, defaultAccount: swap(c.defaultAccount) } : c,
    );
  }
  if (stores.openingBalances !== undefined) {
    const ob = stores.openingBalances;
    out.openingBalances = {
      ...ob,
      accounts: sumInto(ob.accounts) as Record<string, Cents>,
      ...(ob.byDate !== undefined
        ? { byDate: Object.fromEntries(Object.entries(ob.byDate).map(([date, accounts]) => [date, sumInto(accounts) as Record<string, Cents>])) }
        : {}),
    };
  }
  if (stores.budgets !== undefined) {
    out.budgets = Object.fromEntries(Object.entries(stores.budgets).map(([year, byCode]) => [year, sumInto(byCode)]));
  }
  if (stores.vehicleUse !== undefined) {
    out.vehicleUse = stores.vehicleUse.map((v) =>
      v.accounts.some(same) || same(v.counterCode)
        ? { ...v, accounts: [...new Set(v.accounts.map(swap))], counterCode: swap(v.counterCode) }
        : v,
    );
  }
  if (stores.prepayments !== undefined) {
    out.prepayments = stores.prepayments.map((p) => (same(p.accountCode) ? { ...p, accountCode: swap(p.accountCode) } : p));
  }
  if (stores.purchaseOrders !== undefined) {
    out.purchaseOrders = stores.purchaseOrders.map((po) =>
      po.lines.some((l) => same(l.accountCode)) ? { ...po, lines: po.lines.map((l) => ({ ...l, accountCode: swap(l.accountCode) })) } : po,
    );
  }
  if (stores.monthlyBudgets !== undefined) {
    // Merged months add, month by month, as an annual budget's figures do.
    out.monthlyBudgets = Object.fromEntries(
      Object.entries(stores.monthlyBudgets).map(([year, byCode]) => {
        if (byCode[was] === undefined) return [year, byCode];
        const next: Record<string, readonly number[]> = { ...byCode };
        const into = next[now] ?? [];
        const from = byCode[was] ?? [];
        next[now] = Array.from({ length: Math.max(into.length, from.length) }, (_, i) => (into[i] ?? 0) + (from[i] ?? 0));
        delete next[was];
        moved += 1;
        return [year, next];
      }),
    );
  }
  if (stores.customerPrepayments !== undefined) {
    out.customerPrepayments = stores.customerPrepayments.map((p) =>
      p.liabilityAccount !== undefined && same(p.liabilityAccount) ? { ...p, liabilityAccount: swap(p.liabilityAccount) } : p,
    );
  }
  if (stores.assets !== undefined) {
    out.assets = stores.assets.map((a) =>
      swapIn(a, ["assetAccountCode", "accumulatedDepreciationAccountCode", "depreciationAccountCode", "proceedsAccountCode"]),
    );
  }
  if (stores.salesTaxRates !== undefined) out.salesTaxRates = stores.salesTaxRates.map((r) => swapIn(r, ["accountCode"]));
  if (stores.stockAdjustments !== undefined) out.stockAdjustments = stores.stockAdjustments.map((a) => swapIn(a, ["accountCode"]));
  if (stores.tenancies !== undefined) {
    const codes = (list: readonly string[]): string[] => [...new Set(list.map(swap))];
    out.tenancies = stores.tenancies.map((t) =>
      t.accounts.some(same) || (t.sources ?? []).some((s) => s.accounts.some(same))
        ? { ...t, accounts: codes(t.accounts), ...(t.sources !== undefined ? { sources: t.sources.map((s) => ({ ...s, accounts: codes(s.accounts) })) } : {}) }
        : t,
    );
  }
  if (stores.auPayroll?.accounts !== undefined) out.auPayroll = { ...stores.auPayroll, accounts: roles(stores.auPayroll.accounts) };
  if (stores.usPayroll?.accounts !== undefined) out.usPayroll = { ...stores.usPayroll, accounts: roles(stores.usPayroll.accounts) };
  if (stores.settings?.assetExpense !== undefined) {
    out.settings = { ...stores.settings, assetExpense: roles(stores.settings.assetExpense) as Record<string, string> };
  }
  if (stores.tier4Lines !== undefined) out.tier4Lines = rekey(stores.tier4Lines);
  if (stores.ir4Returns !== undefined) out.ir4Returns = returns(stores.ir4Returns);
  if (stores.ir7Returns !== undefined) out.ir7Returns = returns(stores.ir7Returns);
  if (stores.ir9Returns !== undefined) out.ir9Returns = returns(stores.ir9Returns);
  if (stores.trustReturns !== undefined) out.trustReturns = returns(stores.trustReturns);
  if (stores.payroll !== undefined) {
    const payroll = stores.payroll;
    const accounts = payroll.accounts === undefined ? undefined : roles(payroll.accounts);
    out.payroll = {
      ...payroll,
      ...(accounts !== undefined ? { accounts } : {}),
      ...(payroll.employees !== undefined
        ? {
            employees: payroll.employees.map((e) => ({
              ...e,
              ...(e.allowances !== undefined ? { allowances: items(e.allowances) } : {}),
              ...(e.reimbursements !== undefined ? { reimbursements: items(e.reimbursements) } : {}),
              ...(e.deductions !== undefined ? { deductions: items(e.deductions) } : {}),
            })),
          }
        : {}),
      ...(payroll.payRuns !== undefined
        ? {
            payRuns: payroll.payRuns.map((run) => ({
              ...run,
              lines: run.lines.map((l) => ({
                ...l,
                ...(l.allowances !== undefined ? { allowances: items(l.allowances) } : {}),
                ...(l.reimbursements !== undefined ? { reimbursements: items(l.reimbursements) } : {}),
                ...(l.deductions !== undefined ? { deductions: items(l.deductions) } : {}),
              })),
            })),
          }
        : {}),
    };
  }
  return { stores: out as S, moved };
}
