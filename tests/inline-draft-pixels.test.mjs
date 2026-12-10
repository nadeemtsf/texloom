import assert from "node:assert/strict";
import { test } from "node:test";
import { paintInlineDraft } from "../web/core/inline-draft.js";

test("a fractional-scale inline draft paints and places the same physical pixel window", (t) => {
  const previousRatio = Object.getOwnPropertyDescriptor(
    globalThis,
    "devicePixelRatio",
  );
  Object.defineProperty(globalThis, "devicePixelRatio", {
    configurable: true,
    value: 1.25,
  });
  t.after(() => {
    if (previousRatio) {
      Object.defineProperty(globalThis, "devicePixelRatio", previousRatio);
    } else {
      delete globalThis.devicePixelRatio;
    }
  });

  const line = {
    text: "abc",
    x: 10.6,
    y: 20.9,
    width: 15,
    height: 7.6,
    runs: [{ text: "abc", x: 10.6, width: 15, size: 8, baseline: 27.8 }],
  };
  const row = { line, start: 0, end: 3, offsets: [0, 1, 2, 3] };
  const entry = { text: "abc", rows: [row] };
  const page = { lines: [line], shell: { dataset: { pdfWidth: "72" } } };
  const draws = [];
  const context = {
    measureText: (text) => ({ width: text.length * 5 }),
    setTransform: (...args) => draws.push(["transform", ...args]),
    fillRect: (...args) => draws.push(["background", ...args]),
    save() {},
    translate: (...args) => draws.push(["baseline", ...args]),
    scale() {},
    fillText() {},
    restore() {},
  };
  const canvas = { style: {}, getContext: () => context };
  const scale = 1.1;
  const density = 1.25 * scale;
  const [draft] = paintInlineDraft(canvas, page, entry, "abxc", scale, row);

  assert.equal(canvas.width, 30);
  assert.equal(canvas.height, 12);
  assert.deepEqual(canvas.style, {
    left: "10.4px",
    top: "22.4px",
    width: "24px",
    height: "9.6px",
  });
  assert.deepEqual(draws, [
    ["background", 0, 0, 30, 12],
    ["transform", density, 0, 0, density, -13, -28],
    ["baseline", 10.6, 27.8],
  ]);
  assert.deepEqual(draft.stops, [10.6, 15.6, 20.6, 25.6, 30.6]);

  page.lines.push({ x: 11, y: 29.04, width: 2, height: 2 });
  assert.equal(paintInlineDraft(canvas, page, entry, "abxc", scale, row), null);
});
