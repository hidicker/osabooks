import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = mkdtempSync(join(tmpdir(), "nzosa-lender-"));
const bundle = join(out, "lender.mjs");
await build({ entryPoints: [join(root, "src", "daily", "lender-pack.ts")], bundle: true, platform: "node", format: "esm", target: ["node20"], outfile: bundle, logLevel: "silent" });
test.after(() => rmSync(out, { recursive: true, force: true }));
const { buildLenderPackHtml } = await import(pathToFileURL(bundle).href);

test("F103: the bank's pack shows each expense the same way round as its total", () => {
  const part = { lines: [], total: 0 };
  const bs = { currentAssets: part, nonCurrentAssets: part, currentLiabilities: part, nonCurrentLiabilities: part, equity: part, totalAssets: 0, totalLiabilities: 0, totalEquity: 0, netAssets: 0, imbalance: 0 };
  // A report holds an expense as money leaving: below nothing.
  const pl = (rent, refund) => ({
    income: [{ code: "Sales - 200", net: 90_000 }], expenses: [{ code: "Rent - 469", net: -rent }, { code: "Rebates - 470", net: refund }],
    totalIncome: 90_000, totalExpenses: rent - refund, netProfit: 90_000 - rent + refund,
  });
  const aged = { contacts: [], totals: { current: 0, "1-30": 0, "31-60": 0, "61-90": 0, older: 0 }, total: 0 };
  const html = buildLenderPackHtml({
    entityName: "Tui Ltd", currency: "NZD", preparedOn: "1 May 2026", currentYearLabel: "2026", priorYearLabel: "2025", currentRange: { from: "", to: "" }, priorRange: { from: "", to: "" },
    currentPl: pl(50_000, 1_000), priorPl: pl(40_000, 0), currentBs: bs, priorBs: bs, agedAr: aged, agedAp: aged, gstRows: [], unconfirmedCount: 0, money: (c) => (c / 100).toFixed(2), noSalesTax: false,
  });
  const cells = (label) => new RegExp(`<td>${label}</td>([\\s\\S]*?)</tr>`).exec(html)[1].match(/>([^<>\s][^<>]*)</g).map((c) => c.slice(1, -1));
  assert.deepEqual(cells("Rent - 469"), ["500.00", "400.00", "100.00", "+25.0%"]);
  assert.deepEqual(cells("Rebates - 470").slice(0, 1), ["-10.00"]);
  assert.deepEqual(cells("Total Expenses").slice(0, 2), ["490.00", "400.00"]);
  assert.deepEqual(cells("Sales - 200").slice(0, 2), ["900.00", "900.00"]);
});
