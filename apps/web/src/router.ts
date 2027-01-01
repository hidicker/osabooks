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
  period?: string;
  from?: string;
  to?: string;
  compare?: "1";
  gst?: "gross" | "net";
}

export interface ParsedRoute {
  /** The books online the link is to. */
  bookId?: string;
  /** The folder on this computer the link is to (`#/f/<folder>/…`). */
  folderId?: string;
  page: string;
  record?: string;
  params: RouteParams;
}

const BOOK_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A folder's name, as the server allows one: a single ordinary path segment. */
const FOLDER_ID_RE = /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/;
const PAGE_RE = /^[a-z0-9-]+$/;
const PERIOD_RE = /^[a-z0-9-]+$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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
  let folderId: string | undefined;
  if (segments[0] === "f" && segments.length >= 3) {
    const candidate = safeDecode(segments[1] ?? "");
    if (FOLDER_ID_RE.test(candidate)) {
      folderId = candidate;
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
    const period = sp.get("period");
    if (period !== null && period !== "" && period !== "year" && PERIOD_RE.test(period)) params.period = period;
    const from = sp.get("from");
    if (from !== null && ISO_DATE_RE.test(from)) params.from = from;
    const to = sp.get("to");
    if (to !== null && ISO_DATE_RE.test(to)) params.to = to;
    if (sp.get("compare") === "1") params.compare = "1";
    const gst = sp.get("gst");
    if (gst === "gross" || gst === "net") params.gst = gst;
  }

  return {
    ...(bookId !== undefined ? { bookId } : {}),
    ...(folderId !== undefined ? { folderId } : {}),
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
  } else if (route.folderId !== undefined && FOLDER_ID_RE.test(route.folderId)) {
    parts.push("f", route.folderId);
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
  if (route.params.period !== undefined && route.params.period !== "" && route.params.period !== "year" && PERIOD_RE.test(route.params.period)) {
    sp.set("period", route.params.period);
  }
  if (route.params.from !== undefined && ISO_DATE_RE.test(route.params.from)) {
    sp.set("from", route.params.from);
  }
  if (route.params.to !== undefined && ISO_DATE_RE.test(route.params.to)) {
    sp.set("to", route.params.to);
  }
  if (route.params.compare === "1") {
    sp.set("compare", "1");
  }
  if (route.params.gst === "gross" || route.params.gst === "net") {
    sp.set("gst", route.params.gst);
  }
  const query = sp.toString();
  return `#/${parts.join("/")}${query === "" ? "" : `?${query}`}`;
}

/**
 * Decide whether the browser hash should be cleared when switching cloud books
 * (or switching to local/signed-out) before `location.reload()`.
 *
 * Returns `""` when a stale `#/...` route should be cleared so reload opens the
 * newly chosen books rather than bouncing back to the old book ID in the hash.
 * Returns `null` when the hash should be left alone (non-route hashes such as
 * `#access_token=...`, or a deep link already targeting `nextBookId`).
 */
export function syncHashForCloudBookSwitch(hash: string, nextBookId: string | null): string | null {
  if (!hash.startsWith("#/")) return null;
  if (nextBookId !== null && nextBookId !== "") {
    const parsed = parseRoute(hash);
    if (parsed?.bookId !== undefined && parsed.bookId === nextBookId.toLowerCase()) {
      return null;
    }
  }
  return "";
}

/** Clear a stale `#/...` route hash before reloading into a different set of books. */
export function prepareHashForCloudBook(nextBookId: string | null): void {
  if (typeof location === "undefined" || typeof history === "undefined") return;
  const next = syncHashForCloudBookSwitch(location.hash, nextBookId);
  if (next === null) return;
  lastRouteHash = next;
  try {
    history.replaceState(null, "", `${location.pathname}${location.search}${next}`);
  } catch {
    // Ignore in restricted origins.
  }
}

/**
 * The entity filter a link asks for: an entity these books have, or "" for
 * every entity -- the value the pages compare with. A word of its own for
 * "every entity" reads as an entity that owns nothing, and empties them.
 */
export function entityFilterFor(asked: string | undefined, known: readonly { id: string }[]): string {
  return asked !== undefined && known.some((e) => e.id === asked) ? asked : "";
}

/** Build a full shareable URL for a route, preserving the current origin, pathname and search. */
export function routeUrl(route: ParsedRoute): string {
  const hash = formatRoute(route);
  if (typeof location === "undefined") return hash;
  return `${location.origin}${location.pathname}${location.search}${hash}`;
}

let popstateDepth = 0;
let lastRouteHash = "";
const routeListeners: ((hash: string) => void)[] = [];

/** Told of every address the app comes to, by a click, a link or Back. */
export function onRouteSynced(listener: (hash: string) => void): void {
  routeListeners.push(listener);
}

/** True while applying a browser Back/Forward (`popstate`) transition. */
export function isRestoringRoute(): boolean {
  return popstateDepth > 0;
}

/** Run a callback marked as a Back/Forward restoration so it does not push duplicate history. */
export function runInPopstate<T>(fn: () => T): T {
  popstateDepth += 1;
  try {
    return fn();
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
  for (const listener of routeListeners) listener(nextHash);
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

const dirtyGuards: Array<{ isDirty: () => boolean; discard?: () => void }> = [];

/**
 * Register a predicate that returns true while an editor has unsaved changes,
 * plus an optional `discard` callback invoked when the user confirms leaving
 * so subsequent navigations do not re-prompt.
 */
export function registerDirtyGuard(guard: () => boolean, discard?: () => void): void {
  dirtyGuards.push(discard !== undefined ? { isDirty: guard, discard } : { isDirty: guard });
}

/** True if any active editor reports unsaved changes. */
export function hasUnsavedEditorChanges(): boolean {
  return dirtyGuards.some((g) => {
    try {
      return g.isDirty();
    } catch {
      return false;
    }
  });
}

/** Ask the user before leaving an editor with unsaved changes. Returns true if safe to leave. */
export function confirmLeaveDirty(): boolean {
  if (!hasUnsavedEditorChanges()) return true;
  if (typeof window === "undefined") return true;
  const leave = window.confirm("You have unsaved changes. Leave this screen and discard them?");
  if (leave) {
    for (const g of dirtyGuards) {
      let dirty = false;
      try {
        dirty = g.isDirty();
      } catch {
        dirty = false;
      }
      if (dirty) {
        try {
          g.discard?.();
        } catch {
          // Ignore cleanup failure after user confirmed leaving.
        }
      }
    }
  }
  return leave;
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
