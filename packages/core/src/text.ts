/**
 * Reading a file whose encoding nobody wrote down.
 *
 * Xero writes its CSV exports in Windows-1252. Read as UTF-8 they come back
 * with replacement characters wherever a dash, a curly quote or an ellipsis
 * appeared, and an account called "Less Accumulated Depreciation - Vehicles"
 * with an en dash arrives unreadable. That name then goes into the chart, onto
 * the balance sheet, and into anything matching this ledger's accounts against
 * the accounting system's.
 *
 * The obvious fallback -- decode again as Windows-1252 -- is not enough on its
 * own. `TextDecoder("windows-1252")` does not reliably map the 0x80 to 0x9F
 * range on every runtime: on the one this was written against, byte 0x96 came
 * back as U+0096, an invisible control character, rather than as an en dash. So
 * that range is mapped here, from the table the encoding standard gives. It is
 * thirty-two characters and it is the whole of the difference between
 * Windows-1252 and Latin-1.
 */

/** Windows-1252, bytes 0x80 to 0x9F. `null` where the encoding defines none. */
const C1: readonly (number | null)[] = [
  0x20ac, null, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021,
  0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, null, 0x017d, null,
  null, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
  0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, null, 0x017e, 0x0178,
];

/** Decode bytes as Windows-1252, including the range Latin-1 leaves blank. */
export function decodeWindows1252(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) {
    if (byte >= 0x80 && byte <= 0x9f) {
      const mapped = C1[byte - 0x80];
      // A byte the encoding does not define is kept rather than dropped: it is
      // somebody's data, and losing it silently is worse than showing it oddly.
      out += String.fromCodePoint(mapped ?? byte);
      continue;
    }
    out += String.fromCharCode(byte);
  }
  return out;
}

/**
 * Two bytes to a letter, as Excel's "Unicode Text" and some banks save: told by
 * the mark such a file opens with, or, without one, by every other byte of
 * plain text being nothing. Null for a file in one of the other encodings.
 */
function utf16Of(bytes: Uint8Array): "utf-16le" | "utf-16be" | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  const pairs = Math.min(Math.floor(bytes.length / 2), 200);
  if (pairs < 4) return null;
  let first = 0;
  let second = 0;
  for (let i = 0; i < pairs; i += 1) {
    if (bytes[i * 2] === 0) first += 1;
    if (bytes[i * 2 + 1] === 0) second += 1;
  }
  if (second > pairs * 0.7 && first < pairs * 0.1) return "utf-16le";
  if (first > pairs * 0.7 && second < pairs * 0.1) return "utf-16be";
  return null;
}

/**
 * Decode a file, preferring UTF-8 and falling back to Windows-1252.
 *
 * The test is whether a strict UTF-8 read succeeds. Checking the loose read for
 * replacement characters would also work, except that a file may legitimately
 * contain one, and then a perfectly good UTF-8 file gets read as something else.
 */
export function decodeText(bytes: Uint8Array): string {
  const wide = utf16Of(bytes);
  if (wide !== null) return new TextDecoder(wide).decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return decodeWindows1252(bytes);
  }
}

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/**
 * `&amp;` and its like as the letter they stand for, in a bank file that is a
 * kind of XML. An "&" a bank left as it was ("AT&T") is not one of them, and stays.
 */
export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos|nbsp));/gi, (whole, hex?: string, dec?: string, name?: string) => {
    if (name !== undefined) return ENTITIES[name.toLowerCase()] ?? whole;
    const point = hex !== undefined ? parseInt(hex, 16) : Number(dec);
    return point >= 32 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : whole;
  });
}

/**
 * Text with its accents dropped and every letter kept: "Pōneke" is "Poneke".
 *
 * Put back together afterwards, because taking a Korean syllable apart to find
 * its accents leaves it in pieces.
 */
export function withoutAccents(text: string): string {
  if (/^[\x00-\x7f]*$/.test(text)) return text;
  return text.normalize("NFD").replace(/\p{M}+/gu, "").normalize("NFC");
}

/** Text as a search compares it: no accents, no capitals. */
export function searchFold(text: string): string {
  return withoutAccents(text).toLowerCase();
}
