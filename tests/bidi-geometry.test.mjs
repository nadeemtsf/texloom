import test from 'node:test';
import assert from 'node:assert/strict';
import {bindBidiGlyphs,bidiCaretAtOffset,bidiCaretAtX,bidiSelectionSegments,moveBidiCaret} from '../web/core/bidi-geometry.js';
import {acceptWorkspaceReply} from '../web/core/workspace-protocol.js';

const visual=[
  {text:'A',start:0,end:1,direction:'ltr'},
  {text:'ב',start:2,end:3,direction:'rtl'},
  {text:'א',start:1,end:2,direction:'rtl'},
  {text:'B',start:3,end:4,direction:'ltr'},
];
const glyphs=visual.map(({text},index)=>({text,x:10+index*10,y:20,width:8,height:10}));

test('a logical bidi boundary retains two independently placed caret affinities',()=>{
  const clusters=bindBidiGlyphs([visual],[...glyphs].reverse());
  assert.equal(clusters.length,4);
  assert.deepEqual(bidiCaretAtOffset(clusters,1,'trailing'),{offset:1,affinity:'trailing',x:18});
  assert.deepEqual(bidiCaretAtOffset(clusters,1,'leading'),{offset:1,affinity:'leading',x:38});
  assert.deepEqual(bidiCaretAtX(clusters,20),{offset:3,affinity:'trailing',x:20});
  assert.deepEqual(moveBidiCaret(clusters,{offset:1,affinity:'trailing'},1),{offset:3,affinity:'trailing',x:20});
  assert.deepEqual(bidiSelectionSegments(clusters,0,2),[{left:10,right:18},{left:30,right:38}]);
  assert.deepEqual(bidiSelectionSegments(clusters,1,3),[{left:20,right:38}]);
});

test('unexplained, duplicated or ambiguous positions cannot produce a caret map',()=>{
  const ambiguous=visual.map(item=>({...item}));
  ambiguous[1].start=1;ambiguous[1].end=2;ambiguous[2].start=2;ambiguous[2].end=3;
  assert.equal(bindBidiGlyphs([visual,ambiguous],glyphs),null);
  assert.equal(bindBidiGlyphs([visual],glyphs.slice(0,3)),null);
  const repeated=glyphs.map(item=>({...item}));
  repeated[1].x=repeated[0].x;
  assert.equal(bindBidiGlyphs([visual],repeated),null);
  const changed=glyphs.map(item=>({...item}));
  changed[1].text='א';
  assert.equal(bindBidiGlyphs([visual],changed),null);
});

test('separate Hebrew marks bind to one authored grapheme and ambiguous ink is refused', ()=>{
  const order = [
    { text: '\u05d1', start: 2, end: 3, direction: 'rtl' },
    { text: '\u05d0\u05b7', start: 0, end: 2, direction: 'rtl' },
  ];
  const bases = [
    { text: '\u05d1', x: 10, width: 10 },
    { text: '\u05d0', x: 20, width: 10 },
  ];
  const mark = { text: '\u05b7', x: 25, width: 0 };
  const bound = bindBidiGlyphs([order], [...bases, mark]);
  assert.deepEqual(bound.map(({ start, end }) => [start, end]), [[2, 3], [0, 2]]);
  assert.equal(bindBidiGlyphs([order], bases), null);
  assert.equal(bindBidiGlyphs([order], [...bases, { ...mark, x: 20 }]), null);
});

test('the workspace rejects glyph evidence from the wrong build or page',()=>{
  const args={buildId:'build',page:2},reply={build_id:'build',page:2,glyphs};
  assert.equal(acceptWorkspaceReply('inline_glyphs',args,reply),reply);
  assert.throws(()=>acceptWorkspaceReply('inline_glyphs',args,{...reply,build_id:'other'}));
  assert.throws(()=>acceptWorkspaceReply('inline_glyphs',args,{...reply,page:1}));
  assert.throws(()=>acceptWorkspaceReply('inline_glyphs',args,{...reply,glyphs:[{...glyphs[0],x:Infinity}]}));
  assert.throws(()=>acceptWorkspaceReply('inline_glyphs',args,{...reply,glyphs:[{...glyphs[0],text:'ab'}]}));
});
