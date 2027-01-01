import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = join(here, "..");
const repoRoot = join(webRoot, "..", "..");

const out = mkdtempSync(join(tmpdir(), "nzosa-qa-sweep-"));
const myirBundle = join(out, "myir-copy-ui.mjs");
await build({
  entryPoints: [join(webRoot, "src", "daily", "myir-copy-ui.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: myirBundle,
  logLevel: "silent",
});
test.after(() => rmSync(out, { recursive: true, force: true }));

const { roundHalfAwayDollars, plainCopyValue, displayValue } = await import(pathToFileURL(myirBundle).href);

test("myIR whole-dollar rounding is symmetric for negative half-dollars and never prints -$0", () => {
  assert.equal(roundHalfAwayDollars(150), 2);
  assert.equal(roundHalfAwayDollars(-150), -2);
  assert.equal(roundHalfAwayDollars(-40), 0);
  assert.equal(roundHalfAwayDollars(40), 0);

  const negHalf = { section: "Income", box: "Box 2", label: "Sales", amount: -150 };
  assert.equal(plainCopyValue(negHalf, true), "-2");
  assert.equal(displayValue(negHalf, true), "-$2");

  const smallNeg = { section: "Income", box: "Box 3", label: "Rounding", amount: -40 };
  assert.equal(plainCopyValue(smallNeg, true), "0");
  assert.equal(displayValue(smallNeg, true), "$0");
});

test("lender-pack opens blob tab without noopener feature string so download fallback only triggers when blocked", () => {
  const src = readFileSync(join(webRoot, "src", "daily", "lender-pack.ts"), "utf8");
  assert.doesNotMatch(src, /window\.open\([^)]*noopener/);
  assert.match(src, /win\.opener\s*=\s*null/);
});

test("QA RLS hardening migration enforces book_live on shared_invoices and includes accountant in employee portal RPCs", () => {
  const sqlPath = join(repoRoot, "supabase", "migrations", "20261217120000_qa_rls_hardening.sql");
  assert.ok(existsSync(sqlPath), "QA RLS hardening migration must exist");
  const sql = readFileSync(sqlPath, "utf8");
  assert.match(sql, /create or replace function public\.share_invoice[\s\S]*?public\.book_live\(p_book_id\)/i);
  assert.match(sql, /create or replace function public\.list_shared_invoices[\s\S]*?public\.book_live\(p_book_id\)/i);
  assert.match(sql, /create or replace function public\.revoke_shared_invoice[\s\S]*?public\.book_live\(p_book_id\)/i);
  assert.match(sql, /create or replace function public\.get_shared_invoice[\s\S]*?b\.deleted_at is null/i);
  assert.match(sql, /create or replace function public\.employee_portal_invite[\s\S]*?'owner',\s*'accountant',\s*'bookkeeper'/i);
  assert.match(sql, /create or replace function public\.employee_portal_revoke[\s\S]*?'owner',\s*'accountant',\s*'bookkeeper'/i);
  assert.match(sql, /create or replace function public\.employee_leave_request_decide[\s\S]*?'owner',\s*'accountant',\s*'bookkeeper'/i);
});

test("updatePassword sends current_password on PUT /auth/v1/user when current is provided and omits it on recovery", async () => {
  const cloudBundle = join(out, "cloud.mjs");
  await build({
    entryPoints: [join(webRoot, "src", "cloud.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: ["node20"],
    define: { __NZOSA_EDITION__: '"nz"' },
    outfile: cloudBundle,
    logLevel: "silent",
  });

  const store = new Map();
  const now = String(Date.now());
  store.set(
    "nzosa:cloud-session",
    JSON.stringify({
      accessToken: "tok-live",
      refreshToken: "ref-live",
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      userId: "user-1",
      email: "user@example.com",
    }),
  );
  store.set("nzosa:cloud-session-started", now);
  store.set("nzosa:cloud-last-activity", now);

  const origStorage = globalThis.localStorage;
  const origFetch = globalThis.fetch;
  const calls = [];
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: String(url), method: init.method ?? "GET", body });
    if (String(url).includes("/auth/v1/token?grant_type=password")) {
      return new Response(
        JSON.stringify({
          access_token: "tok-check",
          refresh_token: "ref-check",
          expires_in: 3600,
          user: { id: "user-1", email: "user@example.com" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (String(url).endsWith("/auth/v1/user") && init.method === "PUT") {
      return new Response(JSON.stringify({ id: "user-1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
  };

  try {
    const { updatePassword, isStrictOsfHost, sessionPolicyForHost } = await import(pathToFileURL(cloudBundle).href);

    assert.equal(isStrictOsfHost("direct.osabooks.app"), true);
    assert.equal(isStrictOsfHost("pro.osabooks.app"), true);
    assert.equal(isStrictOsfHost("osabooks.app"), false);
    assert.equal(isStrictOsfHost("127.0.0.1"), false);
    assert.equal(sessionPolicyForHost("direct.osabooks.app").idleMs, 30 * 60 * 1000);
    assert.equal(sessionPolicyForHost("direct.osabooks.app").maxMs, 12 * 60 * 60 * 1000);
    assert.equal(sessionPolicyForHost("osabooks.app").idleMs, 14 * 24 * 60 * 60 * 1000);
    assert.equal(sessionPolicyForHost("osabooks.app").maxMs, 30 * 24 * 60 * 60 * 1000);

    const resWithCurrent = await updatePassword("NewPass12345!", "OldPass12345!");
    assert.deepEqual(resWithCurrent, { ok: true });
    const putWithCurrent = calls.find((c) => c.method === "PUT" && c.url.endsWith("/auth/v1/user"));
    assert.deepEqual(putWithCurrent?.body, {
      password: "NewPass12345!",
      current_password: "OldPass12345!",
    });

    calls.length = 0;
    const resRecovery = await updatePassword("RecoveredPass123!");
    assert.deepEqual(resRecovery, { ok: true });
    const putRecovery = calls.find((c) => c.method === "PUT" && c.url.endsWith("/auth/v1/user"));
    assert.deepEqual(putRecovery?.body, { password: "RecoveredPass123!" });
  } finally {
    globalThis.localStorage = origStorage;
    globalThis.fetch = origFetch;
  }
});

test("module presets cover personal/rental/sole-trader/company/enterprise, preserve migration modules, and sidebar defaults fold infrequent groups", () => {
  const modulesSrc = readFileSync(join(webRoot, "src", "modules.ts"), "utf8");
  assert.match(modulesSrc, /export const MODULE_PRESETS/);
  assert.match(modulesSrc, /id:\s*"personal"/);
  assert.match(modulesSrc, /id:\s*"personal-rental"/);
  assert.match(modulesSrc, /id:\s*"commercial-rental"/);
  assert.match(modulesSrc, /id:\s*"sole-trader"/);
  assert.match(modulesSrc, /id:\s*"sole-trader-gst"/);
  assert.match(modulesSrc, /id:\s*"company"/);
  assert.match(modulesSrc, /id:\s*"enterprise"/);
  assert.match(modulesSrc, /What best describes you\?/);
  assert.match(modulesSrc, /MIGRATION_MODULES[\s\S]*?"xero",\s*"sheet"/);
  assert.doesNotMatch(modulesSrc, /small business/i);

  const menuSrc = readFileSync(join(webRoot, "src", "menu.ts"), "utf8");
  assert.match(menuSrc, /DEFAULT_COLLAPSED_GROUPS[\s\S]*?"accounting",\s*"yearend",\s*"ai"/);
  assert.match(menuSrc, /DEFAULT_COLLAPSED_GROUPS\.has\(name\)/);
});

test("top 6 exploratory bug regressions stay fixed across router, Tier 3, year-end, GST reconcile, Books Check, and dark mode CSS", () => {
  // 1. All entities filter is "" (not "all") in applyParsedRoute and Ask AI summary.
  const mainSrc = readFileSync(join(webRoot, "src", "main.ts"), "utf8");
  assert.doesNotMatch(mainSrc, /const nextEntity[\s\S]{0,160}:\s*"all"/);
  assert.match(mainSrc, /chooseEntity\(route\.params\.entity\)/);
  const askAiSrc = readFileSync(join(webRoot, "src", "ask-ai-tools.ts"), "utf8");
  assert.match(askAiSrc, /state\.entityFilter === "" \? "All entities"/);

  // 2. Society report passes openingBalances and banks to tier3Statements.
  const societySrc = readFileSync(join(webRoot, "src", "daily", "society-report-page.ts"), "utf8");
  const tier3Calls = societySrc.match(/tier3Statements\(\{[\s\S]*?\}\)/g) ?? [];
  assert.equal(tier3Calls.length, 2);
  for (const call of tier3Calls) {
    assert.match(call, /openingBalances:\s*state\.ledger\.openingBalances/);
    assert.match(call, /\bbanks\b/);
  }

  // 3. Year-end preview & vehicleBox9 align with Immutable GL confirmed postings.
  const yearEndSrc = readFileSync(join(webRoot, "src", "daily", "year-end.ts"), "utf8");
  assert.match(yearEndSrc, /postedJournals\(persisted \? \{ includeProvisional: false \} : undefined\)/);
  assert.match(yearEndSrc, /line\.transactionId\.replace\(\/\^tx:\/, ""\)/);
  const booksSrc = readFileSync(join(webRoot, "src", "books.ts"), "utf8");
  assert.match(booksSrc, /function vehicleBox9[\s\S]{0,900}includeProvisional: false/);

  // 4. GST reconciliation tags filed returns with entityId, pre-fills explanation amount, and tracks entityFilter in varianceKey.
  const gstSrc = readFileSync(join(webRoot, "src", "daily", "gst-reconcile.ts"), "utf8");
  assert.match(gstSrc, /if \(left !== 0\) amount\.value = formatAmount\(left\)/);
  assert.equal((gstSrc.match(/entityId:\s*activeEntity\.id/g) ?? []).length, 2);
  assert.match(booksSrc, /function varianceKey\(\)[\s\S]{0,350}state\.entityFilter/);

  // 5. showOneLine switches to Reconcile when invoked from another page (e.g. Books Check on Actions/Reports).
  const reconcileSrc = readFileSync(join(webRoot, "src", "daily", "reconcile-page.ts"), "utf8");
  assert.match(reconcileSrc, /export function showOneLine\(id: string\)[\s\S]{0,200}if \(state\.page !== "reconcile"\)[\s\S]{0,120}showPage\("reconcile", "top", \{ record: id, history: "push" \}\)/);

  // 6. Dark mode styling: non-tiling Demo books select, readable + New button, dark system active pill, and dark sidebar contrast.
  const css = readFileSync(join(webRoot, "public", "styles.css"), "utf8");
  assert.match(css, /\.demo-banner-books\s*\{[^}]*background-color:\s*rgba\(0, 0, 0, 0\.28\);[^}]*background-repeat:\s*no-repeat;/);
  assert.match(css, /\.sidebar-nav button\.quick-add-btn\s*\{[^}]*color:\s*var\(--accent-text\);/);
  assert.doesNotMatch(css, /:root:not\(\[data-theme="dark"\]\)\s+\.sidebar-nav button\.active/);
  assert.match(css, /:root\[data-theme="dark"\]\s*\{[^}]*color-scheme:\s*dark;/);
});
