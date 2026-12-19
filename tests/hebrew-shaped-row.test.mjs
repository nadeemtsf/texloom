import assert from "node:assert/strict";
import { test } from "node:test";
import { bindBidiPage } from "../web/core/inline-text.js";

const joiner = "\u034F";
const marked = "שָׁל";
const sourceFile = "main.tex";
const letter = { text: "ש", x: 14, y: 10, width: 6, height: 6 };
const nativeJoiner = { ...letter, text: joiner };
const shinDot = { ...letter, text: "ׁ" };
const qamats = { text: "ָ", x: 15, y: 16, width: 2, height: 1 };
const lamed = { text: "ל", x: 4, y: 9, width: 6, height: 7 };
const extracted = joiner + "ׁשָל";
const line = {
  page: 1,
  x: 4,
  y: 8,
  width: 11,
  height: 10,
  baseline: 16,
  text: extracted,
  runs: [
    {
      text: extracted,
      font: "Example Arial",
      size: 10,
      baseline: 16,
      direction: "rtl",
    },
  ],
};
const native = [nativeJoiner, letter, shinDot, qamats, lamed];

// Model an unwrapped RTL browser range. The Windows package checks the
// actual browser font, pointer hit and focus using the real XeLaTeX output.
function browserLine(text) {
  const offsets = [
    ...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text),
  ];
  const parent = {
    style: {},
    append() {},
    remove() {},
    getBoundingClientRect: () => ({ left: 0 }),
  };
  const node = { parentElement: parent };
  let start = 0;
  let end = 0;
  return {
    body: { append() {} },
    createElement: () => parent,
    createTextNode: () => node,
    createRange: () => ({
      startContainer: node,
      setStart(_node, offset) {
        start = offset;
      },
      setEnd(_node, offset) {
        end = offset;
      },
      collapse() {
        end = start;
      },
      getBoundingClientRect() {
        if (start === end) {
          const left = start === 0 ? 20 : start === text.length ? 4 : 12;
          return { left, right: left };
        }
        return start === offsets[0].index
          ? { left: 14, right: 20 }
          : { left: 4, right: 10 };
      },
      getClientRects: () => [{}],
    }),
  };
}

function binding({ text = marked, glyphs = native, pageLines = [line] } = {}) {
  const index = { byLine: new Map(), bySource: new Map(), entries: [] };
  const flow = { text, expected: text, range: [0, text.length] };
  bindBidiPage(
    index,
    { [sourceFile]: text },
    browserLine(text),
    [{ file: sourceFile, flow, order: 0, line }],
    glyphs,
    pageLines,
  );
  return index.bySource.get(sourceFile)?.get(0);
}

test("coincident extraction metadata permits a bounded native row with exact marked glyphs", () => {
  const entry = binding();
  assert.equal(entry?.text, marked);
  assert.equal(entry.readOnly, false);
  const [row] = entry.rows;
  assert.equal(row.line, line);
  assert.equal(row.nativeBounds.x, 4);
  assert.equal(row.nativeBounds.width, 16);
  assert.deepEqual(
    row.clusters.map(({ text, start, end }) => ({ text, start, end })),
    [
      { text: "ל", start: 3, end: 4 },
      { text: "שָׁ", start: 0, end: 3 },
    ],
  );
});

test("a competing visible row, no page evidence, or a required glyph outside the bound refuses mapping", () => {
  const neighbor = { ...line, x: 16, width: 10, text: "A different row" };
  assert.equal(binding({ pageLines: [line, neighbor] }), undefined);
  assert.equal(binding({ pageLines: [] }), undefined);
  assert.equal(
    binding({ glyphs: [...native.slice(0, -1), { ...lamed, x: -12 }] }),
    undefined,
  );
});

test("authored, unmatched and duplicated joiners remain subject to exact proof", () => {
  assert.equal(binding({ text: "ש" + joiner + "ָׁל" }), undefined);
  assert.equal(
    binding({ glyphs: [{ ...nativeJoiner, x: 18 }, ...native.slice(1)] }),
    undefined,
  );
  assert.equal(
    binding({ glyphs: [...native, { ...nativeJoiner }] }),
    undefined,
  );
});

test("native recovery refuses a wrong or missing Hebrew mark", () => {
  assert.equal(
    binding({ glyphs: native.filter((glyph) => glyph !== qamats) }),
    undefined,
  );
  assert.equal(
    binding({
      glyphs: native.map((glyph) =>
        glyph === shinDot ? { ...glyph, text: "ׂ" } : glyph,
      ),
    }),
    undefined,
  );
});
