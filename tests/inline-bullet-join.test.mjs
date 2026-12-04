import {test} from 'node:test';
import assert from 'node:assert/strict';
import {insertedAtInlineChange, adjacentBulletJoin} from '../web/core/inline-text.js';

test('bullet joins preserve raw separators and reject source or page boundaries', () => {
  const source = '\uFEFF\\item First.\r\n  \\item Second.';
  const first = {file:'items.tex', page:1, start:6, end:12, text:'First.', content:'First.',
    expected_source:source, listItem:true, ordinaryBullet:true};
  const second = {...first, start:21, end:28, text:'Second.', content:'Second.'};
  const index = {entries:[first,second]};
  const join = adjacentBulletJoin(index, second);
  assert.deepEqual(adjacentBulletJoin(index, first, true), join);
  assert.equal(adjacentBulletJoin(index, second, true), null);
  assert.equal(join.first, first);
  assert.equal(join.selection.content, 'First.\r\n  \\item Second.');
  assert.equal(adjacentBulletJoin(index, first), null);
  second.page = 2;
  assert.equal(adjacentBulletJoin(index, second), null);
  second.page = 1;
  second.expected_source = source.replace('\\item Second.', '\\item\\label{keep} Second.');
  first.expected_source = second.expected_source;
  second.start += '\\label{keep}'.length;
  second.end += '\\label{keep}'.length;
  assert.equal(adjacentBulletJoin(index, second), null);
});

test('only text inserted at the structural caret can transfer to a new list item', () => {
  assert.equal(insertedAtInlineChange('First second', 'First𝑋 second', 5), '𝑋');
  assert.equal(insertedAtInlineChange('second', 'new second', 0), 'new ');
  assert.equal(insertedAtInlineChange('First second', 'First second!', 5), null);
  assert.equal(insertedAtInlineChange('First second', 'First econd', 5), null);
});
