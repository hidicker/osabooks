import { cleanIrdNumber, emptyEntityModel, formatIrdNumber, isValidIrdNumber } from "@nzosa/core";
import { state } from "../state.js";
import { saveEntities } from "../books.js";

/**
 * The box for a shareholder's, partner's or owner's IRD number: one field,
 * kept on the entity, wherever a return asks for it (the IR4's question 40,
 * the IR7's partners) and on the entity's own settings.
 *
 * A number that fails Inland Revenue's check digit is not kept: the return it
 * went on would be refused, or credit somebody else.
 */
export function holderIrdInput(entityId: string, name: string, saved: () => void = () => undefined): HTMLElement {
  const held = (): string =>
    state.ledger.entities?.entities.find((e) => e.id === entityId)?.holderIrd?.[name] ?? "";
  const wrap = document.createElement("span");
  const box = document.createElement("input");
  box.type = "text";
  box.inputMode = "numeric";
  box.placeholder = "IRD number";
  box.setAttribute("aria-label", `IRD number of ${name}`);
  box.value = held() === "" ? "" : formatIrdNumber(held());
  const said = document.createElement("span");
  said.className = "field-hint";
  const say = (): boolean => {
    const raw = box.value.trim();
    const ok = raw === "" || isValidIrdNumber(raw);
    said.textContent = ok ? "" : " Not an IRD number: it fails Inland Revenue's check digit, so it is not saved.";
    said.classList.toggle("owners-wrong", !ok);
    return ok;
  };
  say();
  box.addEventListener("input", say);
  box.addEventListener("change", () => {
    if (!say()) return;
    const number = cleanIrdNumber(box.value);
    if (number === cleanIrdNumber(held())) return;
    const live = state.ledger.entities ?? emptyEntityModel();
    void saveEntities(
      {
        ...live,
        entities: live.entities.map((e) => {
          if (e.id !== entityId) return e;
          const all = { ...(e.holderIrd ?? {}) };
          if (number === "") delete all[name];
          else all[name] = number;
          const { holderIrd: _gone, ...rest } = e;
          return Object.keys(all).length > 0 ? { ...rest, holderIrd: all } : rest;
        }),
      },
      `${live.entities.find((e) => e.id === entityId)?.name ?? "Entity"}: IRD number of ${name}`,
    ).then(saved);
  });
  wrap.append(box, said);
  return wrap;
}
