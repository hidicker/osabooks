import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import test from "node:test";
import { build } from "esbuild";
import { nzAccountCheckDigitOk, nzAccountParts } from "@nzosa/core";

const bundled = await build({ entryPoints: [new URL("../src/date-boxes.ts", import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")], bundle: true, format: "esm", write: false });
const { settleTypedDates } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].contents).toString("base64")}`);

/** A page with one date box, and what it is told. */
function page() {
  const handlers = {};
  const told = [];
  const box = {
    tagName: "INPUT", type: "date", value: "",
    dispatchEvent(event) { fire(event.type); return true; },
  };
  const fire = (type, extra = {}) => {
    let stopped = false;
    for (const run of handlers[type] ?? []) run({ target: box, type, stopImmediatePropagation: () => (stopped = true), ...extra });
    if (type === "change" && !stopped) told.push(box.value);
  };
  settleTypedDates({ addEventListener: (type, run) => (handlers[type] ??= []).push(run) });
  const type = (key, value) => { fire("keydown", { key }); if (value !== undefined) { box.value = value; fire("change"); } };
  return { box, told, fire, type };
}

test("a date typed a figure at a time is told once, when the box is left", () => {
  const p = page();
  for (const [key, value] of [["2", "0002-03-05"], ["0", "0020-03-05"], ["2", "0202-03-05"], ["6", "2026-03-05"]]) p.type(key, value);
  assert.deepEqual(p.told, []);
  p.fire("focusout");
  assert.deepEqual(p.told, ["2026-03-05"]);
  p.fire("focusout");
  assert.equal(p.told.length, 1);
});

test("Enter finishes a typed date, and a day picked from the calendar counts at once", () => {
  const p = page();
  p.type("6", "2026-03-05");
  p.type("Enter");
  assert.deepEqual(p.told, ["2026-03-05"]);
  p.fire("pointerdown");
  p.box.value = "2026-03-09";
  p.fire("change");
  assert.deepEqual(p.told, ["2026-03-05", "2026-03-09"]);
});

test("every bank account in the demo books passes its check digit, so a payment file can be made", () => {
  const root = new URL("../public/demo/", import.meta.url);
  const walk = (dir) => readdirSync(dir).flatMap((f) => (statSync(new URL(f, dir)).isDirectory() ? walk(new URL(`${f}/`, dir)) : [new URL(f, dir)]));
  const bad = new Set();
  for (const file of walk(root)) {
    for (const [number] of readFileSync(file, "utf8").matchAll(/\b\d{2}-\d{4}-\d{7}-\d{2,3}\b/g)) {
      const parts = nzAccountParts(number);
      if (parts === null || !nzAccountCheckDigitOk(parts)) bad.add(number);
    }
  }
  assert.deepEqual([...bad], []);
});
