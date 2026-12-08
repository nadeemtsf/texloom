import assert from "node:assert/strict";
import { test } from "node:test";
import { DocumentClient, VisualCommitRefused } from "../web/core/document-client.js";

const file = "main.tex";
const baseline = "base-pdf";
const operation = { kind: "append_paragraph", content: "B" };
function snapshot(revision, source) {
  return {
    revision,
    sources: { [file]: source },
    main: file,
    engine: "pdflatex",
    can_undo: revision > 0,
    can_redo: false,
    selection: null,
    recovery: { draft_id: null, protected_revision: null, error: null },
  };
}
function compiled(request, revision) {
  return {
    ok: true,
    build_id: `pdf-${request.requestId}`,
    revision,
    pdf: [37, 80, 68, 70, 45, 49, 46, 55, 10],
    objects: [],
    log: "",
    engine: "pdflatex",
    seconds: 1,
    verification_eligible: true,
    passes: 2,
    diagnostics: [],
    job_id: request.requestId,
  };
}

test("a newer ordinary preview retires the visual build but lets its token compile again", async () => {
  const calls = [];
  const client = new DocumentClient(async (name, request) => {
    calls.push([name, request]);
    if (name === "document_prepare") return { token: "stage", revision: 1 };
    if (name === "compile_document") return compiled(request, request.token ? 1 : 0);
    assert.equal(name, "document_commit");
    assert.equal(request.buildId, "pdf-3");
    return snapshot(1, "B");
  }, "p", snapshot(0, "A"));
  const { token } = await client.prepare({ [file]: "B" }, baseline, operation);
  const visual = await client.compile(token);
  await client.compile();
  await assert.rejects(client.commit(token, visual.build_id), VisualCommitRefused);
  assert.equal(client.error, null);
  assert.equal(calls.some(([name]) => name === "document_commit" || name === "document_commit_status"), false);
  const current = await client.compile(token);
  assert.deepEqual(await client.commit(token, current.build_id), snapshot(1, "B"));
  assert.deepEqual(calls.map(([name]) => name), [
    "document_prepare", "compile_document", "compile_document", "compile_document", "document_commit",
  ]);
});

test("a wrong direct acknowledgement resolves through one status lookup before dependent typing", async () => {
  const calls = [];
  const adopted = [];
  const statusStarted = Promise.withResolvers();
  const status = Promise.withResolvers();
  const client = new DocumentClient(async (name, request) => {
    calls.push([name, request]);
    if (name === "document_prepare") return { token: "stage", revision: 1 };
    if (name === "compile_document") return compiled(request, 1);
    if (name === "document_commit") return snapshot(1, "Wrong source");
    if (name === "document_commit_status") {
      statusStarted.resolve(request);
      return status.promise;
    }
    assert.equal(name, "document_edit");
    assert.equal(request.revision, 1);
    return { ...snapshot(2, "C"), kind: "source_delta", base_revision: 1 };
  }, "p", snapshot(0, "A"), { changed: next => adopted.push(next) });
  const { token } = await client.prepare({ [file]: "B" }, baseline, operation);
  const built = await client.compile(token);
  const edit = client.commit(token, built.build_id);
  const lookup = await statusStarted.promise;
  assert.deepEqual(lookup, { projectId: "p", token, buildId: built.build_id });
  const after = client.edit(file, [{ offset: 0, length: 1, text: "C" }]);
  assert.equal(client.snapshot.sources[file], "A");
  assert.equal(calls.some(([name]) => name === "document_edit"), false);
  status.resolve({
    status: "committed", token, build_id: built.build_id, from_revision: 0, revision: 1,
    snapshot: snapshot(1, "B"),
  });
  assert.deepEqual(await edit, snapshot(1, "B"));
  await after;
  assert.deepEqual(await client.flush(), snapshot(2, "C"));
  assert.deepEqual(calls.map(([name]) => name), [
    "document_prepare", "compile_document", "document_commit", "document_commit_status", "document_edit",
  ]);
  assert.ok(adopted.every(item => item.sources[file] !== "Wrong source"));
});

test("a probe build cannot commit and a failed replacement retires the earlier permission", async () => {
  const calls = [];
  let preparations = 0;
  const client = new DocumentClient(async (name, request) => {
    calls.push(name);
    if (name === "document_prepare") {
      preparations++;
      if (preparations === 1) return { token: "probe", revision: 0 };
      if (preparations === 2) return { token: "eligible", revision: 1 };
      throw Error("The new prepare reply was dropped");
    }
    assert.equal(name, "compile_document");
    return compiled(request, request.token === "probe" ? 0 : 1);
  }, "p", snapshot(0, "A"));
  const probe = await client.prepare({ [file]: "A" }, baseline);
  const proof = await client.compile(probe.token);
  await assert.rejects(client.commit(probe.token, proof.build_id), VisualCommitRefused);
  const prior = await client.prepare({ [file]: "B" }, baseline, operation);
  const built = await client.compile(prior.token);
  await assert.rejects(client.prepare({ [file]: "C" }, baseline, operation), /dropped/);
  await assert.rejects(client.commit(prior.token, built.build_id), VisualCommitRefused);
  assert.equal(client.error, null);
  assert.deepEqual(calls, ["document_prepare", "compile_document", "document_prepare", "compile_document", "document_prepare"]);
});
