import test from 'node:test';
import assert from 'node:assert/strict';
import { PictureAdjustment, cornerSize, units } from '../web/core/picture-adjustment.js';
import { PictureEditor } from '../web/core/picture-editor.js';

function target(extra = {}) {
  return {
    page: 2,
    control: 4,
    line: 15,
    asset: 'x.png',
    x: 10,
    y: 20,
    width: 120,
    height: 60,
    natural_width: 100,
    natural_height: 75,
    figure: true,
    sizing: 'fixed',
    alignment: '',
    can_align: true,
    rotation: 0,
    trim: [0, 0, 0, 0],
    ...extra,
  };
}
test('all four corner drags keep the opposite corner at two zoom levels', () => {
  for (const scale of [0.75, 2])
    for (const corner of ['nw', 'ne', 'se', 'sw']) {
      const m = new PictureAdjustment(target());
      const dx = (corner.includes('w') ? -60 : 60) * scale;
      const dy = (corner.includes('n') ? -30 : 30) * scale;
      const size = cornerSize(m, corner, dx / scale, dy / scale, true);
      m.setSize(size.width, size.height, corner);
      assert.equal(m.width, 180);
      assert.equal(m.height, 90);
      assert.equal(m.left, corner.includes('w') ? -50 : 10);
      assert.equal(m.top, corner.includes('n') ? -10 : 20);
      assert.equal(m.payload().width, 180000);
      assert.equal(m.payload().height, 90000);
    }
});
test('dimensions, independent axes, percent and reset use unrotated PDF points', () => {
  const m = new PictureAdjustment(target());
  assert.equal(m.changed, false);
  m.resize('width', 2.54 * units.cm);
  assert.equal(m.payload().width, 72000);
  assert.equal(m.payload().height, 36000);
  m.locked = false;
  m.resize('height', 72);
  assert.equal(m.height, 72);
  assert.equal(m.width, 72);
  m.scale(125);
  assert.equal(m.width, 150);
  assert.equal(m.height, 75);
  m.turn(90);
  assert.equal(m.width, 75);
  assert.equal(m.height, 150);
  assert.equal(m.payload().width, 150000);
  m.proportions();
  assert.equal(m.width, 75);
  assert.equal(m.height, 100);
  assert.equal(m.payload().width, 100000);
  assert.equal(Object.hasOwn(m.payload(), 'height'), false);
  assert.equal(m.locked, true);
});
test('quarter turns and crop resets do not silently resize or mutate target data', () => {
  const initial = target({ rotation: 90, trim: [1000, 2000, 3000, 4000] });
  const m = new PictureAdjustment(initial);
  m.turn(180);
  m.crop([0, 0, 0, 0]);
  m.alignment = 'c';
  m.replacement = 'images/texloom-' + 'a'.repeat(64) + '.png';
  const edit = m.payload();
  assert.equal(edit.rotation, 180);
  assert.equal(edit.alignment, 'c');
  assert.equal(edit.width, undefined);
  assert.deepEqual(edit.trim, [0, 0, 0, 0]);
  assert.equal(edit.replacement, m.replacement);
  assert.equal(initial.rotation, 90);
  assert.deepEqual(initial.trim, [1000, 2000, 3000, 4000]);
});
test('invalid dimensions, rotation and crop do not produce edits', () => {
  const m = new PictureAdjustment(target());
  for (const value of [NaN, 0, Infinity, -1, 14401]) assert.throws(() => m.resize('width', value));
  for (const trim of [[10, 0, 90, 0], [0, 20, 0, 60], [0, -1, 0, 0], [0, 0, 0, NaN], []])
    assert.throws(() => m.crop(trim));
  assert.throws(() => m.turn(33));
  assert.throws(() => m.scale(0));
  assert.equal(m.changed, false);
});
function fixture() {
  const main = 'main.tex';
  const state = {
    client: {},
    project: { id: 'one', main },
    revision: 3,
    result: { build_id: 'b' },
    view: { pages: [] },
    sources: { [main]: '\\includegraphics{x.png}', 'other.tex': 'same' },
  };
  const events = [],
    control = {};
  const editor = new PictureEditor({
    document: { createElement: () => ({ decode: async () => {}, naturalWidth: 160, naturalHeight: 96 }) },
    getSession: () => state,
    identity: () => state.project.id + '/' + state.revision,
    ready: () => true,
    notify: message => events.push(message),
    invoke: async (command, args) => {
      events.push({ command, args });
      if (command === 'picture_targets') return { build_id: 'b', pictures: [] };
      if (command === 'plan_adapter') {
        await control.afterPlan?.();
        return { file: main, sources: { ...state.sources, [main]: 'updated' } };
      }
      if (command === 'import_image') return { asset: 'images/texloom-' + 'a'.repeat(64) + '.png' };
      if (command === 'picture_raster') {
        await control.afterRaster?.();
        return { asset: args.asset, build_id: 'b', data: 'iVBORw0KGgo=', width: 160, height: 96 };
      }
      throw Error(command);
    },
    open: async () => control.path ?? null,
    commit: async (sources, options) => {
      events.push({ command: 'commit', sources, options });
      return false;
    },
  });
  editor.sync();
  const hit = { context: editor.context, target: target() };
  editor.selection = { hit, model: new PictureAdjustment(hit.target) };
  editor.ghost = {
    getContext: () => ({
      drawImage: () => {
        control.drawn = true;
      },
    }),
  };
  editor.selection.model.scale(150);
  editor.panel = { checkValidity: () => true };
  editor.parts = { apply: { disabled: false }, message: {}, name: {} };
  editor.busy = busy => {
    editor.pending = busy;
  };
  editor.dismiss = () => {
    editor.selection = null;
  };
  return { state, events, editor, control };
}
test('adjustments send no edits until Apply, which prepares one native history operation', async () => {
  const { editor, events } = fixture();
  editor.selection.model.turn(90);
  editor.selection.model.crop([1, 2, 3, 4]);
  assert.deepEqual(
    events.map(e => e.command),
    ['picture_targets']
  );
  await editor.apply();
  assert.deepEqual(
    events.map(e => e.command),
    ['picture_targets', 'plan_adapter', 'commit']
  );
  const { options, sources } = events.at(-1);
  assert.equal(options.operation.intent.control, 4);
  assert.equal(options.operation.intent.value, events[1].args.request.value);
  assert.equal(options.baselineBuildId, 'b');
  assert.equal(options.expectedIdentity, 'one/3');
  assert.equal(options.ownsTarget(), true);
  assert.equal(sources['other.tex'], 'same');
  assert.match(editor.parts.message.textContent, /could not be verified/);
});
test('abandoned picture planning cannot reach a new document, build or revision', async () => {
  for (const change of [
    s => s.revision++,
    s => (s.result.build_id = 'other'),
    s => (s.client = {}),
    s => (s.view = { pages: [] }),
  ]) {
    const { editor, events, state, control } = fixture();
    control.afterPlan = () => change(state);
    await editor.apply();
    assert.ok(!events.some(e => e.command === 'commit'));
  }
});
test('closing a picture selection or cancelling the picker changes no source or history', async () => {
  const { editor, events, state } = fixture();
  await editor.replace();
  editor.dismiss();
  await editor.apply();
  assert.deepEqual(
    events.map(e => e.command),
    ['picture_targets']
  );
  assert.equal(state.revision, 3);
});
test('replacement uses the staged asset identity only and refuses a stale picker', async () => {
  const { editor, events, state, control } = fixture();
  control.path = 'C:\\dummy\\input.png';
  await editor.replace();
  assert.equal(events.at(-2).command, 'import_image');
  assert.equal(events.at(-2).args.revision, 3);
  assert.equal(events.at(-1).command, 'picture_raster');
  assert.equal(control.drawn, true);
  assert.equal(editor.selection.model.height, 90);
  assert.ok(editor.selection.model.replacement.startsWith('images/texloom-'));
  editor.open = async () => {
    state.revision++;
    return control.path;
  };
  await editor.replace();
  assert.equal(events.filter(e => e.command === 'import_image').length, 1);
  assert.equal(events.filter(e => e.command === 'commit').length, 0);
});
test('a raster arriving after a build change never paints the new view', async () => {
  const { editor, state, control } = fixture();
  control.path = 'C:\\outside.png';
  control.afterRaster = () => {
    state.result.build_id = 'new';
  };
  await editor.replace();
  assert.equal(control.drawn, undefined);
  assert.equal(editor.selection, null);
});
test('crop preview restores all concealed pixels and rotates asymmetric margins', () => {
  const m = new PictureAdjustment(target({ trim: [20000, 0, 0, 0], sizing: 'width' }));
  assert.deepEqual(m.previewRaster(), { left: 37.5, top: 50, width: 125, height: 100, rotation: 0 });
  m.turn(90);
  const turned = m.previewRaster();
  assert.equal(turned.top, 62.5);
  assert.equal(turned.left, 50);
  m.crop([0, 0, 0, 0]);
  m.turn(0);
  assert.deepEqual(m.previewRaster(), { left: 50, top: 50, width: 100, height: 100, rotation: 0 });
  m.replace('staged', 160, 96);
  assert.equal(m.height, 72);
  assert.equal(m.payload().width, undefined);
  m.crop([80, 0, 0, 0]);
  assert.equal(m.height, 144);
  assert.throws(() => m.replace('too-small', 70, 30));
  assert.equal(m.replacement, 'staged');
});
test('replacing a rotated fixed frame changes only the path until the user requests another size', () => {
  const m = new PictureAdjustment(target({ rotation: 90, width: 54, height: 90 }));
  m.replace('new.png', 160, 96);
  assert.deepEqual([m.width, m.height], [54, 90]);
  assert.deepEqual(Object.keys(m.payload()), ['target', 'replacement']);
  m.proportions();
  assert.equal(m.payload().width, 90000);
  assert.equal(m.payload().height, undefined);
});
test('alignment feedback moves the selection within the page and reset uses its original anchor', () => {
  const m = new PictureAdjustment(target({ x: 144 }));
  m.alignment = 'r';
  assert.equal(m.previewLeft(600), 348);
  m.alignment = 'c';
  assert.equal(m.previewLeft(600), 240);
  m.alignment = 'l';
  assert.equal(m.previewLeft(600), 132);
  m.alignment = '';
  assert.equal(m.previewLeft(600), 144);
});

test('a manual frame remains exact even when replacement changes the natural ratio', () => {
  const model = new PictureAdjustment(target({ sizing: 'width', width: 100, height: 75 }));
  model.scale(100);
  assert.equal(model.changed, false);
  model.replace('staged', 160, 96);
  assert.deepEqual([model.width, model.height], [100, 75]);
  assert.deepEqual([model.payload().width, model.payload().height], [100000, 75000]);
  model.proportions();
  assert.equal(model.height, 60);
  assert.equal(model.payload().height, undefined);
});

test('crop at the unchanged explicit size does not silently restore automatic height', () => {
  const model = new PictureAdjustment(target({ sizing: 'width', width: 100, height: 75 }));
  model.resize('width', 100);
  model.crop([20, 0, 0, 0]);
  assert.equal(model.payload().height, 75000);
  model.crop([0, 0, 0, 0]);
  assert.equal(model.changed, false);
});

test('a failed aspect reset leaves the previous lock and dimensions unchanged', () => {
  const m = new PictureAdjustment(target({ natural_width: 1, natural_height: 200 }));
  m.locked = false;
  assert.throws(() => m.proportions(), /Choose a size/);
  assert.equal(m.locked, false);
  assert.equal(m.changed, false);
});

test('Save and zoom reuse discovery but never share hit nodes or cross a view, revision or client', async () => {
  const { editor, events, state } = fixture();
  const count = () => events.filter(e => e.command === 'picture_targets').length;
  const first = editor.context;
  editor.clear();
  editor.sync();
  assert.notEqual(editor.context, first);
  assert.equal(count(), 1);
  state.view = { pages: [] };
  editor.sync();
  state.client = {};
  editor.sync();
  state.revision++;
  editor.sync();
  state.result.build_id = 'next';
  editor.sync();
  assert.equal(count(), 5);
  assert.equal(editor.owns(first), false);
});

test('only the latest request may mount picture controls or report a discovery error', async () => {
  const { editor, events, state } = fixture();
  let complete;
  editor.hit = (_, t) => editor.hits.push({ target: t });
  editor.invoke = () =>
    new Promise(resolve => {
      complete = resolve;
    });
  state.view = { pages: [] };
  editor.sync();
  const stale = complete;
  state.view = { pages: [] };
  editor.sync();
  stale({ build_id: 'b', pictures: [target()] });
  await Promise.resolve();
  assert.equal(editor.hits.length, 0);
  complete({ build_id: 'b', pictures: [target({ control: 9 })] });
  await Promise.resolve();
  assert.equal(editor.hits.length, 1);
  assert.equal(editor.hits[0].target.control, 9);
  assert.equal(events.length, 1);
});

test('lazy document page transforms, bounds and view identity guard picture actions', () => {
  const { editor, state } = fixture();
  const nodes = [];
  const shell = { dataset: { pdfWidth: '600', pdfHeight: '800' }, append: n => nodes.push(n) };
  editor.document.createElement = () => ({ style: {}, dataset: {}, setAttribute() {}, remove() {} });
  const page = (state.view.pages[1] = {
    shell,
    selectionReason: 'Old movement limit',
    pictureCoordinates: false,
  });
  const context = editor.context;
  editor.hit(context, target());
  assert.equal(nodes.length, 0);
  page.pictureCoordinates = true;
  editor.hit(context, target({ x: 550 }));
  assert.equal(nodes.length, 0);
  editor.hit(context, target());
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].style.width, '20%');
  state.revision++;
  editor.selection = null;
  nodes[0].onclick({ stopPropagation() {} });
  assert.equal(editor.selection, null);
});

test('a bad size cannot become valid when the original preview finishes decoding', async () => {
  const { editor, events } = fixture();
  const selected = editor.selection;
  const node = { classList: { toggle() {} } };
  selected.node = node;
  selected.hit.node = node;
  Object.assign(selected.hit, { w: 600, h: 800 });
  const inputs = [
    'width',
    'height',
    'percent',
    'left',
    'right',
    'top',
    'bottom',
    'lock',
    'angle',
    'align',
    'uncrop',
  ];
  for (const k of inputs) editor.parts[k] = {};
  editor.parts.unit = { value: 'bp' };
  editor.parts.width.value = '0';
  editor.ghost.style = {};
  editor.layer = { style: {}, dataset: {} };
  editor.change(m => m.resize('width', 0), 'width');
  await editor.loadOriginal(selected);
  assert.equal(selected.fullImage, true);
  assert.equal(selected.previewError, undefined);
  assert.equal(editor.parts.width.value, '0');
  assert.equal(editor.parts.apply.disabled, true);
  await editor.apply();
  assert.equal(
    events.some(e => e.command === 'plan_adapter'),
    false
  );
  editor.change(m => m.resize('width', 90), 'width');
  assert.equal(editor.parts.apply.disabled, false);
});
