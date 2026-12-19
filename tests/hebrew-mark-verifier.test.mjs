import test from "node:test";
import assert from "node:assert/strict";
import { bindBidiGlyphLayout } from "../web/core/bidi-geometry.js";
import { findBidiCandidates } from "../web/core/inline-text.js";

const letter = { text: "ש", x: 20, width: 8 };
const neighbor = { text: "ל", x: 10, width: 7 };
const qamats = { text: "\u05B8", x: 22, width: 2 };
const shinDot = { text: "\u05C1", x: 25, width: 1 };
const visual = [
  { text: "ל", start: 3, end: 4, direction: "rtl" },
  { text: "שָׁ", start: 0, end: 3, direction: "rtl" },
];

test("independent Hebrew marks bind to the exact authored cluster while keeping its caret edges", () => {
  const result = bindBidiGlyphLayout(
    [visual],
    [letter, shinDot, neighbor, qamats],
  );
  assert.deepEqual(
    result?.clusters.map(({ text, start, end, left, right }) => ({
      text,
      start,
      end,
      left,
      right,
    })),
    [
      { text: "ל", start: 3, end: 4, left: 10, right: 17 },
      { text: "שָׁ", start: 0, end: 3, left: 20, right: 28 },
    ],
  );
});

test("the fallback refuses missing, wrong and ambiguously positioned Hebrew marks", () => {
  assert.equal(bindBidiGlyphLayout([visual], [letter, neighbor, qamats]), null);
  assert.equal(
    bindBidiGlyphLayout(
      [visual],
      [letter, neighbor, qamats, { ...shinDot, text: "\u05C2" }],
    ),
    null,
  );
  assert.equal(
    bindBidiGlyphLayout(
      [visual],
      [letter, { ...neighbor, x: 21 }, qamats, shinDot],
    ),
    null,
  );
  assert.equal(
    bindBidiGlyphLayout(
      [visual],
      [letter, neighbor, qamats, { ...shinDot, x: 31 }],
    ),
    null,
  );
});

test("a Hebrew row without extracted marks is shortlisted only when source and painted rows are unique", () => {
  const line = { text: "של", page: 1, runs: [{ dir: "rtl" }] };
  const group = {
    file: "main.tex",
    primary: { text: "שָׁל", expected: "שָׁל", range: [0, 4] },
    paragraphs: [],
  };
  assert.equal(
    findBidiCandidates({ pages: [{ number: 1, lines: [line] }] }, [group]).get(
      1,
    )?.[0]?.line,
    line,
  );
  assert.equal(
    findBidiCandidates({ pages: [{ number: 1, lines: [line, { ...line }] }] }, [
      group,
    ]).size,
    0,
  );
  assert.equal(
    findBidiCandidates({ pages: [{ number: 1, lines: [line] }] }, [
      group,
      { ...group, file: "notes.tex" },
    ]).size,
    0,
  );
});

const markedHebrew = "זה שָׁלוֹם פשוט";
const hebrewExtraction = "זה \u034Fׁשָל\u034Fֹום פשוט";
const hebrewFlow = (text) => ({
  file: "main.tex",
  primary: { text, expected: text, range: [202, 202 + text.length] },
  paragraphs: [],
});
const hebrewLine = (text) => ({
  text,
  page: 1,
  runs: [{ text, direction: "rtl", x: 30, width: 47 }],
});

test("the exact PDF.js Hebrew shaping joiners do not hide a unique marked source flow", () => {
  const line = hebrewLine(hebrewExtraction);
  const group = hebrewFlow(markedHebrew);
  const view = { pages: [{ number: 1, lines: [line] }] };
  assert.equal(
    findBidiCandidates(view, [group]).get(1)?.[0]?.flow,
    group.primary,
  );
  assert.equal(findBidiCandidates(view, [group]).get(1)?.[0]?.line, line);

  const other = hebrewLine(hebrewExtraction.replaceAll("\u034F", ""));
  const ambiguous = { pages: [{ number: 1, lines: [line, other] }] };
  assert.equal(findBidiCandidates(ambiguous, [group]).size, 0);
  assert.equal(
    findBidiCandidates(view, [hebrewFlow(markedHebrew.replace("ש", "ש\u034F"))])
      .size,
    0,
  );
});

test("two mixed-direction marked Hebrew rows stay ambiguous across both shortlist paths", () => {
  const prefix = "Example ";
  const mixed = (rendered) => ({
    text: prefix + rendered,
    page: 1,
    runs: [
      { text: prefix, direction: "ltr", x: 10, width: 20 },
      { text: rendered, direction: "rtl", x: 30, width: 47 },
    ],
  });
  const lines = [
    mixed(hebrewExtraction),
    mixed(hebrewExtraction.replaceAll("\u034F", "")),
  ];
  const view = { pages: [{ number: 1, lines }] };
  assert.equal(
    findBidiCandidates(view, [hebrewFlow(prefix + markedHebrew)]).size,
    0,
  );
});
