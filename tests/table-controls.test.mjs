import assert from 'node:assert/strict';
import {test} from 'node:test';
import {renderTableControls} from '../web/core/table-controls.js';

function controls() {
  const created = [], calls = [];
  const document = {
    createElement(tag) {
      const node = {
        tag, classList: {toggle() {}}, append() {}, setAttribute(name, value) { this[name] = value; },
        focus() { document.activeElement = this; this.onfocus?.(); },
        click() { if (!this.disabled) this.onclick(); },
      };
      created.push(node);
      return node;
    },
  };
  const grid = ['cell_0_0', 'cell_0_1', 'cell_1_0', 'cell_1_1', 'table_caption'];
  renderTableControls(document, document.createElement('fieldset'), {
    label: 'Test grid', parameters: grid.map(key => ({key, label: key, value: 'same'})),
  }, (...args) => calls.push(args));
  const button = label => created.find(node => node.tag === 'button' && node.textContent === label);
  const inputs = created.filter(node => node.tag === 'input');
  function key(key, modifiers = {}) {
    let prevented = false;
    document.activeElement.onkeydown({key, ...modifiers, preventDefault() { prevented = true; }});
    return prevented;
  }
  return {document, inputs, button, calls, key};
}

test('keyboard navigation and pointer commands address the same repeated cell and respect edges', () => {
  const {document, inputs, button, calls, key} = controls();
  inputs[0].focus();
  assert.equal(button('Move row up').disabled, true);
  assert.equal(button('Move column left').disabled, true);
  assert.ok(key('ArrowRight', {altKey: true}));
  assert.equal(document.activeElement, inputs[1]);
  key('ArrowRight', {altKey: true});
  assert.equal(document.activeElement, inputs[1]);
  assert.equal(key('ArrowDown', {altKey: true, isComposing: true}), false);
  assert.equal(document.activeElement, inputs[1]);
  key('ArrowDown', {altKey: true});
  assert.equal(document.activeElement, inputs[3]);
  button('Move row up').click();
  assert.deepEqual(calls, [['up_1_1', '']]);
});

test('pending table text blocks structural edits, permits reset and commits only its intended field', () => {
  const {document, inputs, button, calls, key} = controls();
  inputs[2].focus();
  inputs[2].value = 'new & 30%';
  inputs[2].oninput();
  assert.equal(inputs[0].readOnly, true);
  assert.equal(button('Delete row').disabled, true);
  button('Delete row').click();
  assert.equal(key('Enter', {isComposing: true}), false);
  assert.deepEqual(calls, []);
  button('Reset text').click();
  assert.equal(inputs[2].value, 'same');
  assert.equal(document.activeElement, inputs[2]);
  assert.equal(button('Delete row').disabled, false);
  assert.equal(inputs[4].readOnly, false);
  inputs[4].focus();
  inputs[4].value = 'Prices & totals';
  inputs[4].oninput();
  assert.ok(key('Enter'));
  assert.deepEqual(calls, [['table_caption', 'Prices & totals']]);
});
