import type { IsoDate } from "./dates.js";
import { daysInMonth } from "./dates.js";

/**
 * When a document has to be paid, said as a term rather than as a date.
 *
 * Two kinds: so many days after the date, or a day of the month after it.
 * They are not the same thing counted differently. An invoice of the 1st due
 * on the 20th of the following month is 50 days away in March and 49 in
 * April; kept as a number of days it drifts to the 18th, then the 17th (F62).
 */
export type PaymentTerm =
  | { days: number }
  /** 31 is the last day of the month, however long that month is. */
  | { dayOfNextMonth: number };

/** The due date of a document dated `issued` on these terms. */
export function dueOn(issued: IsoDate, term: PaymentTerm): IsoDate {
  const [y = 0, m = 1, d = 1] = issued.split("-").map(Number);
  if ("days" in term) return new Date(Date.UTC(y, m - 1, d + term.days)).toISOString().slice(0, 10);
  const year = m === 12 ? y + 1 : y;
  const month = m === 12 ? 1 : m + 1;
  const day = Math.min(Math.max(1, term.dayOfNextMonth), daysInMonth(year, month));
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Terms as a contact has them in words: "Net 30", "20th of the following
 * month", "Due on receipt". Null when they do not say one of the two kinds
 * plainly, so the caller uses the books' own default rather than a guess.
 */
export function readPaymentTerm(text: string | undefined): PaymentTerm | null {
  const said = (text ?? "").trim().toLowerCase();
  if (said === "") return null;
  if (/receipt|immediate|^cash$|^cod$|cash on delivery/.test(said)) return { days: 0 };
  // Counted from the end of the month: neither of the two kinds.
  if (/\beom\b/.test(said)) return null;
  if (/\b(end|last day) of (the )?((following|next) month|month following)\b/.test(said)) return { dayOfNextMonth: 31 };
  const ofMonth = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:day\s+)?(?:of\s+)?(?:the\s+)?(?:(?:following|next)\s+month|month\s+following)\b/.exec(said) ?? /^(\d{1,2})(?:st|nd|rd|th)$/.exec(said);
  if (ofMonth !== null) {
    const day = Number(ofMonth[1]);
    return day >= 1 && day <= 31 ? { dayOfNextMonth: day } : null;
  }
  const weeks = /^(\d{1,2}) weeks?$/.exec(said);
  if (weeks !== null) return { days: Number(weeks[1]) * 7 };
  const days = /\bnet\s*(\d{1,3})\b/.exec(said) ?? /\b(\d{1,3})\s*days?\b/.exec(said) ?? /^(\d{1,3})$/.exec(said);
  return days === null ? null : { days: Number(days[1]) };
}

/** A term in words: "30 days after the date", "the 20th of the following month". */
export function paymentTermSaid(term: PaymentTerm): string {
  if ("days" in term) return term.days === 0 ? "on the date" : `${term.days} day${term.days === 1 ? "" : "s"} after the date`;
  if (term.dayOfNextMonth >= 31) return "the last day of the following month";
  const n = term.dayOfNextMonth;
  const th = n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th";
  return `the ${n}${th} of the following month`;
}

/**
 * The term one document's dates look like, as a starting answer to be shown
 * and changed: dates alone cannot tell 20 days from the 20th. A due date in
 * the following month that is not a usual number of days away is a day of it.
 */
export function termOfDates(issued: IsoDate, due: IsoDate | null): PaymentTerm | null {
  if (due === null) return null;
  const days = Math.max(0, Math.round((Date.parse(due) - Date.parse(issued)) / 86_400_000));
  const [y = 0, m = 1] = issued.split("-").map(Number);
  const [dy = 0, dm = 1, dd = 1] = due.split("-").map(Number);
  const following = dy * 12 + dm === y * 12 + m + 1;
  if (!following || [7, 10, 14, 15, 21, 28, 30, 45, 60].includes(days)) return { days };
  return { dayOfNextMonth: dd === daysInMonth(dy, dm) ? 31 : dd };
}
