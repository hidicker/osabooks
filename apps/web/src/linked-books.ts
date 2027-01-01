import { listBooks, signedIn } from "./cloud.js";
import type { ParsedRoute } from "./router.js";
import { backendKind, ledgerId, ledgerName, ledgers, openCloudBookId } from "./store.js";

/**
 * Which set of books a link belongs to, when it is not the one open.
 *
 * A link names its books: `#/b/<id>/…` for books kept online, `#/f/<folder>/…`
 * for a folder on this computer. Followed with other books open, its invoice
 * number would open whatever record has that number there (F53).
 */
export type LinkedBooks =
  /** The books open now, or a link that names none (an older one). */
  | { kind: "open" }
  | { kind: "cloud"; id: string; name: string }
  | { kind: "folder"; id: string; name: string }
  | { kind: "missing"; why: string };

export async function onlineBooksOf(route: ParsedRoute): Promise<LinkedBooks> {
  if (route.bookId === undefined || route.bookId === openCloudBookId().toLowerCase()) return { kind: "open" };
  if (!signedIn()) {
    return {
      kind: "missing",
      why: "That link is to books kept online. Sign in on the Books page, then open it again.",
    };
  }
  const found = (await listBooks()).find((b) => b.id.toLowerCase() === route.bookId);
  return found === undefined
    ? {
        kind: "missing",
        why: "That link points to a set of books you do not have access to. Showing your current books instead.",
      }
    : { kind: "cloud", id: found.id, name: found.name };
}

/** The same for a folder; only known once the books have loaded and said where they are kept. */
export async function folderBooksOf(route: ParsedRoute): Promise<LinkedBooks> {
  if (route.folderId === undefined) return { kind: "open" };
  const asked = route.folderId.toLowerCase();
  const inFolder = backendKind() === "folder";
  if (inFolder && ledgerId().toLowerCase() === asked) return { kind: "open" };
  const found = inFolder ? (await ledgers()).find((one) => one.id.toLowerCase() === asked) : undefined;
  return found === undefined
    ? {
        kind: "missing",
        why:
          `That link is to books called “${route.folderId}”, kept on a computer, and they are not among the ` +
          "books here. Showing your current books instead.",
      }
    : { kind: "folder", id: found.id, name: found.name };
}

/** The question before a link changes which folder is open: never done unasked. */
export function switchQuestion(to: string): string {
  return `That link is to ${to}, and ${ledgerName() || "another set of books"} is open.\n\nOpen ${to}?`;
}
