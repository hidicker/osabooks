import { lastSyncedHash, onRouteSynced } from "./router.js";

/**
 * What to say about the link just followed: the page, invoice or contact it
 * names is not in these books.
 *
 * Kept apart from `state.startupMessage`, which is about the books as they
 * opened and stays. This is about one address, so it goes as soon as the app
 * is at another: kept with the other, "Invoice INV-9999 was not found" was
 * still across the top three pages later (F51).
 */
let said = "";
let at = "";

/** The page opened instead is already on screen, its address already set. */
export function sayLinkNotice(text: string): void {
  said = text;
  at = lastSyncedHash();
  draw();
}

export function linkNotice(): string {
  return said;
}

/** The app is at `hash` now: what was said about any other address goes. */
function arrived(hash: string): void {
  if (said === "" || hash === at) return;
  said = "";
  draw();
}

function draw(): void {
  if (typeof document === "undefined") return;
  const element = document.getElementById("route-notice");
  if (element === null) return;
  element.textContent = said;
  element.hidden = said === "";
}

onRouteSynced(arrived);

/** "Invoice INV-9999 is not in these books." One wording for every kind of record a link can name. */
export function notInTheseBooks(what: string, instead: string): string {
  return `${what} is not in these books. Showing ${instead} instead.`;
}
