import assert from "node:assert/strict";
import { test } from "node:test";
import { DocumentClient } from "../web/core/document-client.js";
function snapshot(revision, source) {
  return {
    revision,
    sources: { "main.tex": source },
    main: "main.tex",
    engine: "auto",
    can_undo: true,
    can_redo: false,
    selection: null,
    recovery: { draft_id: null, protected_revision: null, error: null },
  };
}

test("visual entry identity is scoped to the history reply and missing on ordinary history", async () => {
  const observed = [];
  const calls = [];
  const before = snapshot(7, "Before.");
  const after = snapshot(8, "Visual edit.");
  const client = new DocumentClient(async (name, args) => {
    calls.push([name, args]);
    if (args.revision === 8) return { snapshot: snapshot(9, "Before."), visual_entry_revision: 5 };
    if (args.revision === 9) return { snapshot: snapshot(10, "Visual edit."), visual_entry_revision: 5 };
    return snapshot(11, "Ordinary edit.");
  }, "p", after, { changed: next => observed.push(next) });

  const undone = await client.history(false);
  assert.equal(undone.visualEntryRevision, 5);
  assert.deepEqual(undone.sources, before.sources);
  const redone = await client.history(true);
  assert.equal(redone.visualEntryRevision, 5);
  assert.deepEqual(redone.sources, after.sources);
  const ordinary = await client.history(false);
  assert.equal(Object.hasOwn(ordinary, "visualEntryRevision"), false);
  assert.equal(Object.hasOwn(client.snapshot, "visualEntryRevision"), false);
  assert.equal(Object.hasOwn(await client.flush(), "visualEntryRevision"), false);
  assert.ok(observed.every(next => !Object.hasOwn(next, "visualEntryRevision")));
  assert.deepEqual(calls.map(([name, args]) => [name, args.revision, args.redo]), [
    ["document_history", 8, false],
    ["document_history", 9, true],
    ["document_history", 10, false],
  ]);
});

test("malformed or out-of-range visual history identity cannot adopt a snapshot", async () => {
  const existing = snapshot(8, "Existing.");
  for (const bad of [
    { snapshot: snapshot(9, "Other."), visual_entry_revision: 0 },
    { snapshot: snapshot(9, "Other."), visual_entry_revision: 9 },
    { snapshot: snapshot(8, "Other."), visual_entry_revision: 5 },
    { snapshot: snapshot(9, "Other."), visual_entry_revision: 5, unexpected: true },
  ]) {
    const client = new DocumentClient(async () => bad, "p", existing);
    await assert.rejects(client.history(false));
    assert.deepEqual(client.snapshot, existing);
  }
});
