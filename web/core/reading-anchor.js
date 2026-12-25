// A view-only scroll hint. Never return an edit target from this module.
import { hasRtlScript, sourceReader } from './inline-text.js';

function plain(entry) {
  return entry?.kind === 'source' && !entry.readOnly && !entry.repeatedText &&
    !entry.listItem && entry.headingAfter === undefined && !entry.bidiLayout &&
    !entry.generatedAnchors?.length && typeof entry.text === 'string' && entry.text.trim() &&
    !hasRtlScript(entry.text) && !/\p{Bidi_Control}/u.test(entry.text) &&
    typeof entry.content === 'string' && entry.content.length > 0 &&
    typeof entry.expected_source === 'string';
}

function uniqueSource(index, entry) {
  const source = entry.expected_source;
  const read = index.sourceSlices?.get(entry.file) ?? sourceReader(source);
  if (read(entry.start, entry.end) !== entry.content) return false;
  const first = source.indexOf(entry.content);
  return first >= 0 && source.indexOf(entry.content, first + 1) === -1;
}

function plainRow(row) {
  const line = row?.line;
  return line && !row.clusters && !line.bidiMarks && !line.ambiguousMarks &&
    !line.runs?.some(run => run.direction === 'rtl');
}

// Only follow a single line near the viewport center. In a margin, on
// overlapping columns or over unbound material the page fraction wins.
function centeredRow(view, anchor) {
  const number = Number(anchor.page);
  const page = view.pages[number - 1];
  const height = view.pageSizes.get(number)?.height;
  if (!page || !(height > 0) || !Number.isFinite(anchor.fraction)) return null;
  const y = height * anchor.fraction;
  let match = null;
  for (const line of page.lines) {
    if (!Number.isFinite(line.y) || !(line.height > 0)) continue;
    const delta = y - (line.y + line.height / 2);
    if (Math.abs(delta) > line.height * 0.7) continue;
    if (match) return null;
    if (view.inlineIndex.segments?.has(line)) return null;
    const item = view.inlineIndex.byLine.get(line);
    if (!plain(item?.entry) || !plainRow(item.row) || item.row.line.page !== number) return null;
    match = { entry: item.entry, offset: item.row.start, delta };
  }
  return match;
}

function replacement(previous, index, original) {
  let match = null;
  for (const entry of index.entries) {
    if (entry.file !== original.file || entry.text !== original.text) continue;
    if (match || !plain(entry) || entry.content !== original.content) return null;
    match = entry;
  }
  // Positions are local to each snapshot. An earlier edit can change the
  // start offset without changing the referenced source or display text.
  return match && uniqueSource(previous, original) && uniqueSource(index, match) ? match : null;
}

export function reflowReadingAnchor(before, after, anchor) {
  if (!anchor || !before?.inlineIndex || !after?.inlineIndex ||
      (!before.lazy && !after.lazy) ||
      before.result?.verification_eligible !== true || after.result?.verification_eligible !== true) {
    return anchor;
  }
  const point = centeredRow(before, anchor);
  if (!point) return anchor;
  const entry = replacement(before.inlineIndex, after.inlineIndex, point.entry);
  if (!entry) return anchor;
  const row = entry.rows.find(item => item.start <= point.offset && point.offset < item.end);
  if (!plainRow(row)) return anchor;
  const { page, y, height } = row.line;
  const pageHeight = after.pageSizes.get(page)?.height;
  if (!(pageHeight > 0) || !(height > 0)) return anchor;
  const fraction = (y + height / 2 + point.delta) / pageHeight;
  return fraction >= 0 && fraction <= 1 ? { page: String(page), fraction } : anchor;
}
