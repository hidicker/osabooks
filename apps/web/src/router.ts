/**
 * Hash-based URL router for OsaBooks (`#/reconcile`, `#/reports/pl?year=2026`,
 * `#/invoices/INV-0042`, `#/b/<cloudBookId>/invoices/INV-0042`).
 *
 * Hash routes work identically on Cloudflare Workers, the local Node server,
 * and the desktop app without server-side SPA fallbacks or relative-asset
 * breakage, and browsers never transmit `#...` fragments to servers (so route
 * IDs never appear in access logs or Referer headers).
 *
 * Non-route hashes such as Supabase auth callbacks (`#access_token=...`,
 * `#error=...`) and in-page section anchors (`#import-feed`, `#rules-body`)
 * do not start with `#/` and are left completely untouched.
 */

export interface RouteParams {
  entity?: string;
  year?: string;
  basis?: string;
}

export interface ParsedRoute {
  bookId?: string;
  page: string;
  record?: string;
  params: RouteParams;
}

const BOOK_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_RE = /^[a-z0-9-]+$/;

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Parse a location hash into a structured route, or null if the hash is not
 * an app route (empty, auth callback, or in-page anchor).
 */
export function parseRoute(hash: string): ParsedRoute | null {
  if (!hash.startsWith("#/")) return null;
  const body = hash.slice(2);
  const qIndex = body.indexOf("?");
  const pathPart = qIndex === -1 ? body : body.slice(0, qIndex);
  const queryPart = qIndex === -1 ? "" : body.slice(qIndex + 1);

  const segments = pathPart.split("/").filter((s) => s !== "");
  if (segments.length === 0) return null;

  let bookId: string | undefined;
  let offset = 0;
  if (segments[0] === "b" && segments.length >= 3) {
    const candidate = safeDecode(segments[1] ?? "");
    if (BOOK_ID_RE.test(candidate)) {
      bookId = candidate.toLowerCase();
      offset = 2;
    }
  }

  const rawPage = safeDecode(segments[offset] ?? "").toLowerCase();
  if (!PAGE_RE.test(rawPage)) return null;

  const rest = segments.slice(offset + 1).map(safeDecode);
  const record = rest.length > 0 ? rest.join("/") : undefined;

  const params: RouteParams = {};
  if (queryPart !== "") {
    const sp = new URLSearchParams(queryPart);
    const entity = sp.get("entity");
    if (entity !== null && entity !== "" && entity !== "all") params.entity = entity;
    const year = sp.get("year");
    if (year !== null && /^\d{4}$/.test(year)) params.year = year;
    const basis = sp.get("basis");
    if (basis === "posted" || basis === "cash") params.basis = basis;
  }

  return {
    ...(bookId !== undefined ? { bookId } : {}),
    page: rawPage,
    ...(record !== undefined && record !== "" ? { record } : {}),
    params,
  };
}

/** Format a route back into its canonical `#/...` hash string. */
export function formatRoute(route: ParsedRoute): string {
  const parts: string[] = [];
  if (route.bookId !== undefined && BOOK_ID_RE.test(route.bookId)) {
    parts.push("b", route.bookId.toLowerCase());
  }
  parts.push(encodeURIComponent(route.page));
  if (route.record !== undefined && route.record !== "") {
    // Encode each slash-separated segment so IDs containing "/" survive round-trips.
    parts.push(encodeURIComponent(route.record));
  }
  const sp = new URLSearchParams();
  if (route.params.entity !== undefined && route.params.entity !== "" && route.params.entity !== "all") {
    sp.set("entity", route.params.entity);
  }
  if (route.params.year !== undefined && /^\d{4}$/.test(route.params.year)) {
    sp.set("year", route.params.year);
  }
  if (route.params.basis === "posted" || route.params.basis === "cash") {
    sp.set("basis", route.params.basis);
  }
  const query = sp.toString();
  return `#/${parts.join("/")}${query === "" ? "" : `?${query}`}`;
}

/** Build a full shareable URL for a route, preserving the current origin, pathname and search. */
export function routeUrl(route: ParsedRoute): string {
  const hash = formatRoute(route);
  if (typeof location === "undefined") return hash;
  return `${location.origin}${location.pathname}${location.search}${hash}`;
}

let popstateDepth = 0;
let lastRouteHash = "";

/** True while applying a browser Back/Forward (`popstate`) transition. */
export function isRestoringRoute(): boolean {
  return popstateDepth > 0;
}

/** Run a callback marked as a Back/Forward restoration so it does not push duplicate history. */
export function runInPopstate(fn: () => void): void {
  popstateDepth += 1;
  try {
    fn();
  } finally {
    popstateDepth -= 1;
  }
}

/** The last hash written or restored by the router (used if a dirty-form guard cancels Back). */
export function lastSyncedHash(): string {
  return lastRouteHash;
}

/** Push or replace the browser URL hash for `route`. */
export function syncRoute(route: ParsedRoute, mode: "push" | "replace" = "push"): void {
  if (typeof history === "undefined" || typeof location === "undefined") return;
  const nextHash = formatRoute(route);
  lastRouteHash = nextHash;
  if (popstateDepth > 0) return;
  if (location.hash === nextHash) return;
  const nextUrl = `${location.pathname}${location.search}${nextHash}`;
  try {
    if (mode === "replace") history.replaceState(null, "", nextUrl);
    else history.pushState(null, "", nextUrl);
  } catch {
    // Restricted environments (e.g. opaque origins) still navigate in-memory.
  }
}

/** Update the browser tab title so tabs and Back/Forward history lists are readable. */
export function setDocumentTitle(pageLabel: string): void {
  if (typeof document === "undefined") return;
  const clean = pageLabel.trim();
  document.title = clean === "" ? "OsaBooks" : `${clean} – OsaBooks`;
}

// --- Dirty-form guards -----------------------------------------------------

const dirtyGuards: Array<() => boolean> = [];

/** Register a predicate that returns true while an editor has unsaved changes. */
export function registerDirtyGuard(guard: () => boolean): void {
  dirtyGuards.push(guard);
}

/** True if any active editor reports unsaved changes. */
export function hasUnsavedEditorChanges(): boolean {
  return dirtyGuards.some((g) => {
    try {
      return g();
    } catch {
      return false;
    }
  });
}

/** Ask the user before leaving an editor with unsaved changes. Returns true if safe to leave. */
export function confirmLeaveDirty(): boolean {
  if (!hasUnsavedEditorChanges()) return true;
  if (typeof window === "undefined") return true;
  return window.confirm("You have unsaved changes. Leave this screen and discard them?");
}

/** Copy a shareable deep link to the clipboard and briefly flash the button label. */
export function copyRouteLink(route: ParsedRoute, button: HTMLButtonElement): void {
  const url = routeUrl(route);
  const original = button.textContent ?? "Copy link";
  const done = () => {
    button.textContent = "Copied link";
    window.setTimeout(() => {
      button.textContent = original;
    }, 1800);
  };
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(url).then(done, () => {
      window.prompt("Copy this link:", url);
    });
  } else {
    window.prompt("Copy this link:", url);
  }
}
