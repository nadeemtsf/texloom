import assert from "node:assert/strict";
import { test } from "node:test";
import { ProjectControls } from "../web/core/project-controls.js";

const main = "main.tex";
const notes = "notes.tex";
const path = "C:/fixture";
const encoding = "windows-1252";

function fixture() {
  class Element extends EventTarget {
    open = false;
    value = "";
    children = [];
    append(...children) { this.children.push(...children); }
    replaceChildren() { this.children = []; }
    setAttribute() {}
    showModal() { this.open = true; }
    close() {
      if (this.open) {
        this.open = false;
        this.dispatchEvent(new Event("close"));
      }
    }
  }

  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const document = {
    getElementById: element,
    createElement: () => new Element(),
    activeElement: element("project-review-encoding"),
  };
  const projects = element("project-dialog");
  const dialog = element("encoding-dialog");
  const pathInput = element("project-path");
  const convert = element("encoding-convert");
  const visible = element("encoding-preview");
  const notices = [];
  const requests = [];
  const adoptions = [];
  const state = {};
  const controls = new ProjectControls({
    document,
    getState: () => state,
    lock: () => { state.saving = true; },
    unlock: () => { state.saving = false; },
    flush: async () => {},
    open: async () => "C:/destination",
    notify: notice => notices.push(notice),
    adopt: async project => {
      adoptions.push(project);
      state.project = project;
    },
    invoke: async (name, args) => {
      const reply = Promise.withResolvers();
      requests.push({ name, args, ...reply });
      if (name === "recent_projects") return [];
      if (name === "convert_encoding") return { path: "C:/destination/converted" };
      if (name === "open_project") return { id: "converted" };
      return reply.promise;
    },
  });
  projects.showModal();
  pathInput.value = path;

  function completeReview(files) {
    requests.findLast(request => request.name === "review_encoding").resolve({
      root: path,
      fingerprint: "file inventory",
      files: files.map(file => ({ file, sha256: `hash for ${file}`, detected: encoding })),
    });
  }
  async function review(files) {
    const pending = controls.reviewEncoding();
    completeReview(files);
    await pending;
    assert.equal(dialog.open, true);
  }
  function row(index) {
    const [, choice, button] = element("encoding-files").children[index].children;
    return {
      choose(value) {
        choice.value = value;
        choice.onchange();
      },
      startPreview() {
        const result = button.onclick();
        return { ...requests.at(-1), result };
      },
    };
  }
  return { controls, document, projects, dialog, pathInput, convert, visible, notices, requests, adoptions, completeReview, review, row };
}

for (const interruption of ["focus round trip", "path round trip", "Projects close and reopen"]) {
  test(`A delayed review loses ownership after a ${interruption}`, async () => {
    const f = fixture();
    const pending = f.controls.reviewEncoding();
    if (interruption === "focus round trip") {
      const trigger = f.document.activeElement;
      f.document.activeElement = f.pathInput;
      trigger.dispatchEvent(new Event("blur"));
      f.document.activeElement = trigger;
    } else if (interruption === "path round trip") {
      for (const value of ["C:/another", path]) {
        f.pathInput.value = value;
        f.pathInput.dispatchEvent(new Event("input"));
      }
    } else {
      f.projects.close();
      await f.controls.show();
    }
    f.completeReview([main]);
    await pending;
    assert.equal(f.dialog.open, false);
  });
}

test("Both decoded files count while the most recent request owns the visible preview", async () => {
  const f = fixture();
  await f.review([main, notes]);
  const first = f.row(0).startPreview();
  const latest = f.row(1).startPreview();
  latest.resolve("newest preview");
  await latest.result;
  assert.equal(f.convert.disabled, true);
  first.resolve("earlier preview");
  await first.result;
  assert.equal(f.visible.value, "newest preview");
  assert.equal(f.convert.disabled, false);
});

test("An encoding round trip retires the pending decode for that file", async () => {
  const f = fixture();
  await f.review([main]);
  const row = f.row(0);
  const earlier = row.startPreview();
  row.choose("iso-8859-1");
  row.choose(encoding);
  earlier.resolve("superseded preview");
  await earlier.result;
  assert.equal(f.visible.value, "");
  assert.equal(f.convert.disabled, true);
  const latest = row.startPreview();
  latest.resolve("current preview");
  await latest.result;
  assert.equal(f.visible.value, "current preview");
  assert.equal(f.convert.disabled, false);
});

test("Only the current decode failure is announced", async () => {
  const f = fixture();
  await f.review([main]);
  const row = f.row(0);
  const earlier = row.startPreview();
  const current = row.startPreview();
  earlier.reject(Error("superseded failure"));
  current.reject(Error("current failure"));
  await Promise.all([earlier.result, current.result]);
  assert.deepEqual(f.notices, ["current failure"]);

  const dismissed = row.startPreview();
  f.dialog.close();
  dismissed.reject(Error("dismissed failure"));
  await dismissed.result;
  assert.deepEqual(f.notices, ["current failure"]);
});

for (const wait of ["folder picker", "source flush"]) {
  test(`Changing the reviewed choice during the ${wait} prevents creating a copy`, async () => {
    const f = fixture();
    await f.review([main]);
    const row = f.row(0);
    const preview = row.startPreview();
    preview.resolve("decoded");
    await preview.result;
    const paused = Promise.withResolvers();
    const entered = Promise.withResolvers();
    const pause = () => {
      entered.resolve();
      return paused.promise;
    };
    if (wait === "folder picker") f.controls.open = pause;
    else f.controls.flush = pause;
    const pending = f.controls.convert();
    await entered.promise;
    row.choose("iso-8859-1");
    paused.resolve("C:/destination");
    await pending;
    assert.deepEqual(f.requests.map(request => request.name), ["review_encoding", "preview_encoding"]);
    assert.deepEqual(f.adoptions, []);
  });
}

test("A fresh review after dismissal cannot revive a pending conversion", async () => {
  const f = fixture();
  await f.review([main]);
  const preDismissal = f.row(0).startPreview();
  preDismissal.resolve("decoded");
  await preDismissal.result;
  const picker = Promise.withResolvers();
  f.controls.open = () => picker.promise;
  const obsolete = f.controls.convert();
  f.dialog.close();
  await f.review([main]);
  const afterDismissal = f.row(0).startPreview();
  afterDismissal.resolve("decoded");
  await afterDismissal.result;
  picker.resolve("C:/destination");
  await obsolete;
  assert.equal(f.requests.some(request => request.name === "convert_encoding"), false);
});

test("The newest picker can create and adopt exactly one copy with the reviewed fingerprint", async () => {
  const f = fixture();
  await f.review([main]);
  const preview = f.row(0).startPreview();
  preview.resolve("decoded");
  await preview.result;
  const older = Promise.withResolvers();
  const newer = Promise.withResolvers();
  const pickers = [older, newer];
  f.controls.open = () => pickers.shift().promise;
  const oldAttempt = f.controls.convert();
  const newAttempt = f.controls.convert();
  older.resolve("C:/outdated");
  await oldAttempt;
  newer.resolve("C:/destination");
  await newAttempt;

  const copies = f.requests.filter(request => request.name === "convert_encoding");
  assert.equal(copies.length, 1);
  assert.deepEqual(copies[0].args, {
    path,
    parent: "C:/destination",
    fingerprint: "file inventory",
    choices: [{ file: main, encoding, sha256: `hash for ${main}` }],
  });
  assert.deepEqual(f.adoptions, [{ id: "converted" }]);
  assert.equal(f.dialog.open, false);
  assert.equal(f.projects.open, false);
});
