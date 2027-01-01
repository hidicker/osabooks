/**
 * Dates typed a part at a time.
 *
 * A date box tells the page it has changed after every key that leaves a
 * whole date, so typing 5/3/2026 over another date says the year is 0002,
 * then 0020, then 0202. A page that draws itself again on a change took the
 * box away after the first of those, with the rest still to be typed. So a
 * change made with the keyboard waits until the date is finished: Enter, or
 * leaving the box. A day picked from the calendar counts at once.
 */
export function settleTypedDates(root: Document | HTMLElement): void {
  const typing = new WeakSet<HTMLInputElement>();
  const waiting = new WeakSet<HTMLInputElement>();
  const dateBox = (event: Event): HTMLInputElement | null => {
    const at = event.target as HTMLInputElement | null;
    return at !== null && at.tagName === "INPUT" && at.type === "date" ? at : null;
  };
  const settle = (box: HTMLInputElement): void => {
    typing.delete(box);
    if (!waiting.delete(box)) return;
    box.dispatchEvent(new Event("change", { bubbles: true }));
  };
  root.addEventListener("keydown", (event) => {
    const box = dateBox(event);
    if (box === null) return;
    if ((event as KeyboardEvent).key === "Enter") settle(box);
    else if ((event as KeyboardEvent).key !== "Tab") typing.add(box);
  }, true);
  // A press in the box is the calendar being used, not a date being typed.
  root.addEventListener("pointerdown", (event) => {
    const box = dateBox(event);
    if (box !== null) typing.delete(box);
  }, true);
  root.addEventListener("change", (event) => {
    const box = dateBox(event);
    if (box === null || !typing.has(box)) return;
    event.stopImmediatePropagation();
    waiting.add(box);
  }, true);
  root.addEventListener("focusout", (event) => {
    const box = dateBox(event);
    if (box !== null) settle(box);
  }, true);
}
