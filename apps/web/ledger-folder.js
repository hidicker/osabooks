/**
 * A ledger folder: the files that are the books.
 *
 * The folder is the truth. The browser holds a working copy of it and writes
 * every change back here, so what is on disk is what you have — no export step,
 * nothing to remember, and a folder you can copy, back up or put in Dropbox.
 *
 * One file per part rather than one big one. Transactions never change after
 * they are imported and are much the largest thing here; decisions change on
 * every click and are small. Keeping them apart means confirming a coding
 * writes a few kilobytes instead of rewriting several megabytes, which is the
 * whole reason writing on every change is affordable.
 *
 * Every write is to a temporary file that is then renamed into place. A rename
 * within a directory is atomic on every filesystem this will meet, so a crash
 * or a power cut leaves either the old file or the new one, never half of
 * either. That guarantee is what makes it safe to call a file the truth.
 */
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { lockedWriteRefusal } from "@nzosa/core";

/**
 * The parts a ledger is made of.
 *
 * `transactions` is written once by an import and then only read. Everything
 * else is a decision someone made about them.
 */
export const PARTS = [
  "transactions",
  "decisions",
  "chart",
  "entities",
  "rules",
  "invoices",
  "allocations",
  "assets",
  "journals",
  "reference",
  "rulesarchive",
  "filed",
  "events",
  "payroll",
  "posted",
];

const META = "ledger.json";

/** What an empty ledger holds, so a caller never has to test for absence. */
function emptyPart(part) {
  if (part === "transactions" || part === "invoices" || part === "allocations") return [];
  if (part === "assets" || part === "journals" || part === "reference") return [];
  if (part === "chart" || part === "filed" || part === "events") return [];
  // Not {}: the app iterates `entities`, and an object without it is a
  // plausible-looking value that fails at the point of use rather than here.
  if (part === "entities") return { entities: [], accounts: {}, banks: {} };
  if (part === "payroll") return { employerIrd: "", employees: [], payRuns: [] };
  if (part === "posted") return { version: 1, nextSeq: 1, entries: {}, reversals: {} };
  return {};
}

/**
 * Read a part, and the version it is at.
 *
 * A version is a counter, not a hash: it only has to say "this is not what you
 * read", and a counter does that without hashing megabytes on every write.
 */
export function readPart(folder, part) {
  const file = join(folder, `${part}.json`);
  if (!existsSync(file)) return { version: 0, data: emptyPart(part) };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    // Written by this app: {version, data}. Anything else is a plain file
    // somebody put there by hand, which is still worth reading.
    if (parsed && typeof parsed === "object" && "version" in parsed && "data" in parsed) {
      return { version: Number(parsed.version) || 0, data: parsed.data };
    }
    return { version: 0, data: parsed };
  } catch (error) {
    throw new Error(`${part}.json could not be read: ${error.message}`);
  }
}

/**
 * Replace a part, if the caller was looking at the current one.
 *
 * `expected` is the version the caller last read. When it does not match, the
 * write is refused and the current state is handed back rather than one writer
 * silently overwriting another. Nothing does that today -- the CLI is locked
 * out while the server runs -- but the check costs nothing now and is painful
 * to retrofit once two people share a ledger over a network.
 */
/** Whether a part holds nothing: an empty list, or an object with no keys. */
function isEmpty(value) {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") {
    // The decisions file is an object of collections; it is empty when all of
    // them are, not when the wrapper happens to have keys.
    const values = Object.values(value);
    if (values.length === 0) return true;
    return values.every((v) => isEmpty(v));
  }
  return false;
}

/** Why a part may not be written, or null; `read` gives another part as it will be. */
function refusal(current, part, data, expected, allowEmpty, read) {
  if (expected !== undefined && expected !== null && current.version !== expected) {
    return { ok: false, conflict: current };
  }

  // Emptying a part that holds something is almost always a bug rather than an
  // intention: an app whose memory is incomplete writing over a file that is
  // not. Clearing goes through archiveLedger and never through here, so the
  // only honest caller is one that says outright that it means it.
  if (!allowEmpty && isEmpty(data) && !isEmpty(current.data)) {
    return { ok: false, refusedEmpty: true, current };
  }

  // Lock dates, held here as the hosted books hold them in the database: a
  // write that would change a locked period is refused whoever sends it -- a
  // stale tab, an older app, a script -- not only when the page notices.
  // A part written for the first time is books being made (an import, a
  // restore into a cleared folder), not a change to what was locked.
  const locked = current.version === 0 ? null : lockedWriteRefusal(part, current.data, data, read);
  return locked === null ? null : { ok: false, locked, current };
}

export function writePart(folder, part, data, expected, allowEmpty = false) {
  const result = writeParts(folder, [{ part, data, version: expected, allowEmpty }]);
  return result.ok ? { ok: true, version: result.versions[0] } : result;
}

/**
 * Write several parts of one change: all of them, or none.
 *
 * An asset's sale is its date in one file and its proceeds in another. Written
 * one after the other, the second refused left the first behind: an asset
 * sold for nothing (F77). Every part is checked before any is written, as the
 * hosted books do in one transaction. A refusal names its part.
 */
export function writeParts(folder, writes) {
  mkdirSync(folder, { recursive: true });
  const coming = new Map();
  const read = (other) => (coming.has(other) ? coming.get(other) : readPart(folder, other).data);
  const ready = [];
  for (const { part, data, version, allowEmpty } of writes) {
    const current = readPart(folder, part);
    const refused = refusal(current, part, data, version, allowEmpty === true, read);
    if (refused !== null) return { ...refused, part };
    coming.set(part, data);
    ready.push({ part, version: current.version + 1, data });
  }
  const placed = [];
  try {
    for (const one of ready) {
      one.file = join(folder, `${one.part}.json`);
      one.temporary = join(folder, `.${one.part}.json.writing`);
      one.was = ready.length > 1 && existsSync(one.file) ? readFileSync(one.file) : null;
      writeFileSync(one.temporary, JSON.stringify({ version: one.version, data: one.data }, null, 1));
    }
    for (const one of ready) {
      renameSync(one.temporary, one.file);
      placed.push(one);
    }
  } catch (error) {
    // A file held open by something else: what was already put in place goes back.
    for (const one of placed) {
      if (one.was === null) rmSync(one.file, { force: true });
      else writeFileSync(one.file, one.was);
    }
    for (const one of ready) if (one.temporary !== undefined) rmSync(one.temporary, { force: true });
    throw error;
  }
  return { ok: true, versions: ready.map((one) => one.version) };
}

/** Every part, with its version. What the app loads on start. */
export function readLedger(folder) {
  finishRestore(folder);
  const parts = {};
  const problems = [];
  for (const part of PARTS) {
    try {
      parts[part] = readPart(folder, part);
    } catch (error) {
      parts[part] = { version: 0, data: emptyPart(part) };
      problems.push(error.message);
    }
  }
  return { folder, parts, problems, meta: readMeta(folder) };
}

/** The ledger's own name, so a folder can say what it is. */
export function readMeta(folder) {
  const file = join(folder, META);
  if (!existsSync(file)) return { name: "", created: "" };
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { name: "", created: "" };
  }
}

export function writeMeta(folder, meta) {
  mkdirSync(folder, { recursive: true });
  const file = join(folder, META);
  const temporary = join(folder, `.${META}.writing`);
  writeFileSync(temporary, JSON.stringify(meta, null, 1));
  renameSync(temporary, file);
}

/**
 * Move the whole ledger aside into a dated folder.
 *
 * Clearing has to actually clear -- a clear that leaves files to reload is not
 * a clear -- but deleting a year of books on one click is not something to be
 * casual about. Moving them keeps both: the ledger is gone, and it is still
 * there if it turns out it should not have been.
 */
export function archiveLedger(folder) {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const into = join(folder, "archive", stamp);
  mkdirSync(into, { recursive: true });

  let moved = 0;
  for (const name of readdirSync(folder)) {
    if (name === "archive" || name.startsWith(".")) continue;
    if (!name.endsWith(".json")) continue;
    // Not the meta file. That says what this folder is called, which survives
    // its contents being cleared -- archiving it renamed "My books" back to
    // "my-books" the first time anything was cleared.
    if (name === META) continue;
    renameSync(join(folder, name), join(into, name));
    moved += 1;
  }
  return { archived: join("archive", stamp), moved };
}

/**
 * Copy one set of books into a new folder beside it.
 *
 * For trying something without risk -- a sandbox of this year's books, or a
 * set to test a new chart on. Only the books themselves are copied: not the
 * lock (the copy is open nowhere), not the dated archives (they belong to the
 * books they were taken from), and a fresh name so the two are never
 * confused. Refuses a folder that already holds books rather than mixing two
 * sets together.
 */
export function copyLedger(from, to, name) {
  if (!existsSync(from)) throw new Error("Those books do not exist.");
  if (existsSync(to) && readdirSync(to).some((file) => file.endsWith(".json"))) {
    throw new Error("A set of books with that name already exists.");
  }
  mkdirSync(to, { recursive: true });
  let copied = 0;
  for (const file of readdirSync(from)) {
    if (file === "archive" || file.startsWith(".") || file === META) continue;
    if (!file.endsWith(".json")) continue;
    copyFileSync(join(from, file), join(to, file));
    copied += 1;
  }
  // The files attached to them, which the books name by id.
  if (existsSync(join(from, "attachments"))) cpSync(join(from, "attachments"), join(to, "attachments"), { recursive: true });
  writeMeta(to, { name, created: new Date().toISOString(), copiedFrom: readMeta(from).name || "" });
  return { copied };
}

/** Ledger folders side by side, so switching books is a list rather than a path. */
export function listLedgers(root) {
  if (!existsSync(root)) return [];
  const out = [];
  for (const name of readdirSync(root, { withFileTypes: true })) {
    if (!name.isDirectory() || name.name === "archive" || name.name.startsWith(".")) continue;
    const folder = join(root, name.name);
    const meta = readMeta(folder);
    const transactions = readPart(folder, "transactions");
    out.push({
      id: name.name,
      name: meta.name || name.name,
      transactions: Array.isArray(transactions.data) ? transactions.data.length : 0,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Who, if anyone, has these books open.
 *
 * A lock is written while an app is using a folder and removed when it stops.
 * It was read only by the command line, and not by the app itself -- so a
 * second copy of the app opened the same folder quite happily, and two of them
 * wrote their own in-memory state over each other. That is how a chart of
 * ninety-three accounts became one of seventy-seven.
 *
 * A lock whose process is gone is ignored rather than obeyed: a crash should
 * not shut somebody out of their own books until they work out which file to
 * delete.
 */
export function heldBy(folder) {
  const lock = join(folder, ".open-by");
  if (!existsSync(lock)) return null;
  try {
    const held = JSON.parse(readFileSync(lock, "utf8"));
    if (typeof held.pid !== "number") return null;
    if (held.pid === process.pid) return null;
    try {
      // Signal 0 asks whether the process exists without disturbing it.
      process.kill(held.pid, 0);
    } catch {
      return null;
    }
    return held;
  } catch {
    return null;
  }
}

/** Remove a temporary file left behind by a write that never finished. */
export function tidy(folder) {
  if (!existsSync(folder)) return;
  finishRestore(folder);
  for (const name of readdirSync(folder)) {
    if (name.startsWith(STAGED)) rmSync(join(folder, name), { recursive: true, force: true });
    if (name.endsWith(".writing")) rmSync(join(folder, name), { force: true });
  }
}

/**
 * The dated copies sitting beside a set of books.
 *
 * Clearing does not delete: it moves the files into `archive/<stamp>/`. That
 * was true from the start and invisible from the app, which told people there
 * was no undo while the undo sat one folder away. Listing them is what turns a
 * safety net into one somebody can actually reach.
 *
 * Newest first, with enough of a summary to tell one from another -- a date
 * alone does not say which copy is the one with the year's coding in it.
 */
export function listArchives(folder) {
  const root = join(folder, "archive");
  if (!existsSync(root)) return [];

  const out = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const at = join(root, entry.name);

    const count = (part) => {
      try {
        const parsed = JSON.parse(readFileSync(join(at, `${part}.json`), "utf8"));
        const data = parsed.data ?? parsed;
        return Array.isArray(data) ? data.length : 0;
      } catch {
        return 0;
      }
    };

    out.push({
      stamp: entry.name,
      transactions: count("transactions"),
      invoices: count("invoices"),
      accounts: count("chart"),
    });
  }

  out.sort((a, b) => b.stamp.localeCompare(a.stamp));
  return out;
}

/**
 * Put a dated copy back.
 *
 * What is there now is archived first, so restoring is itself reversible --
 * somebody reaching for an old copy is already having a bad day, and taking
 * the current one away without a copy would be the second mistake.
 *
 * The meta file is left alone for the same reason archiving skips it: it says
 * what these books are called, which is a fact about the folder rather than
 * about any one copy of its contents.
 */
export function restoreArchive(folder, stamp) {
  if (!/^[0-9-]+$/.test(stamp)) return { ok: false, error: "not a copy name" };

  const from = join(folder, "archive", stamp);
  if (!existsSync(from)) return { ok: false, error: "no such copy" };

  const saved = archiveLedger(folder);

  let restored = 0;
  for (const name of readdirSync(from)) {
    if (!name.endsWith(".json") || name === META) continue;
    copyFileSync(join(from, name), join(folder, name));
    restored += 1;
  }

  return { ok: true, restored, saved: saved.archived };
}

/**
 * Putting a backup file back: all of it, or none.
 *
 * Every part is first written beside the books, in a folder of its own, where
 * nothing reads it. Only once all of them are there are they made ready, by
 * one rename, and from then on the restore is done whatever happens: the
 * books it replaces go into a dated copy, and the new parts into their place.
 * A power cut before that rename leaves the books as they were; one after it
 * is finished by the next opening. Written part by part over the books, a
 * failure half way left some of each (F87).
 */
const STAGED = ".restoring-";
const READY = ".restore-ready";
const PLACING = ".restore-placing";
const COPY_NAME = "copy-name";

const stagedFolder = (folder, token) => {
  if (!/^[a-z0-9-]{8,64}$/.test(token)) throw new Error("not a restore");
  return join(folder, `${STAGED}${token}`);
};

export function stagePart(folder, token, part, data) {
  if (!PARTS.includes(part)) throw new Error(`no such part: ${part}`);
  const into = stagedFolder(folder, token);
  mkdirSync(into, { recursive: true });
  writeFileSync(join(into, `${part}.json`), JSON.stringify({ version: 0, data }, null, 1));
}

export function dropStaged(folder, token) {
  rmSync(stagedFolder(folder, token), { recursive: true, force: true });
}

/** Put the staged parts in place of the books. `parts` are all it should hold: one missing, and nothing is done. */
export function commitRestore(folder, token, parts) {
  const from = stagedFolder(folder, token);
  const missing = parts.find((part) => !PARTS.includes(part) || !existsSync(join(from, `${part}.json`)));
  if (missing !== undefined || !parts.includes("transactions")) {
    return { ok: false, error: `the backup did not all arrive (${missing ?? "transactions"})` };
  }
  for (const part of PARTS) {
    if (!parts.includes(part)) {
      rmSync(join(from, `${part}.json`), { force: true });
      continue;
    }
    // A version past the one it replaces, so a page still holding the old
    // books is refused rather than saving over the new ones.
    let held = 0;
    try {
      held = readPart(folder, part).version;
    } catch {
      // Unreadable: one more reason to be restoring it.
    }
    const { data } = readPart(from, part);
    writeFileSync(join(from, `${part}.json`), JSON.stringify({ version: held + 1, data }, null, 1));
  }
  let stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  while (existsSync(join(folder, "archive", stamp))) stamp += "-1";
  writeFileSync(join(from, COPY_NAME), stamp);
  renameSync(from, join(folder, READY));
  return { ok: true, saved: finishRestore(folder) };
}

const bookFiles = (folder) => readdirSync(folder).filter((n) => n.endsWith(".json") && !n.startsWith(".") && n !== META);

/** Carry a restore that was made ready through to its end. Returns the dated copy's place, or null where there is none to finish. */
export function finishRestore(folder) {
  const ready = join(folder, READY);
  const placing = join(folder, PLACING);
  let copy = null;
  if (existsSync(ready)) {
    const stamp = readFileSync(join(ready, COPY_NAME), "utf8");
    const into = join(folder, "archive", stamp);
    mkdirSync(into, { recursive: true });
    try {
      for (const name of bookFiles(folder)) {
        renameSync(join(folder, name), join(into, name));
      }
      renameSync(ready, placing);
    } catch (error) {
      // A file held open by something else. The books go back as they were,
      // and the restore is not half done but not done.
      for (const name of readdirSync(into)) renameSync(join(into, name), join(folder, name));
      rmSync(into, { recursive: true, force: true });
      rmSync(ready, { recursive: true, force: true });
      throw error;
    }
    copy = join("archive", stamp);
  }
  if (existsSync(placing)) {
    copy ??= join("archive", readFileSync(join(placing, COPY_NAME), "utf8"));
    for (const name of bookFiles(placing)) renameSync(join(placing, name), join(folder, name));
    rmSync(placing, { recursive: true, force: true });
  }
  return copy;
}
