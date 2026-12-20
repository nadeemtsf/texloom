import test from 'node:test';
import assert from 'node:assert/strict';
import {bidiNumberSpans,bindBidiGlyphLayout,bindBidiGlyphs,bidiCaretAtOffset,bidiCaretAtX,bidiSelectionSegments,moveBidiCaret} from '../web/core/bidi-geometry.js';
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

test('each eligible number stays in one isolate without changing authored offsets or styles',()=>{
  const text='א A 123 B\u00a045 ב';
  const first=text.indexOf('123');
  const second=text.indexOf('45');
  const spans=bidiNumberSpans(text,[{end:first,family:'one'},{end:text.length,family:'two',underline:true}]);
  assert.deepEqual(spans,[
    {end:first,family:'one',isolate:false},
    {end:first+3,family:'two',underline:true,isolate:true},
    {end:second,family:'two',underline:true,isolate:false},
    {end:second+2,family:'two',underline:true,isolate:true},
    {end:text.length,family:'two',underline:true,isolate:false},
  ]);
  const parts=spans.map(({end},index)=>text.slice(index?spans[index-1].end:0,end));
  assert.equal(parts.join(''),text);
  assert.deepEqual(parts.filter((_,index)=>spans[index].isolate),['123','45']);
  assert.equal(bidiNumberSpans(text,[{end:first+1,family:'one'},{end:text.length,family:'two'}]),null);
  assert.equal(bidiNumberSpans('א 123 ב'),null);
});

test('an isolated digit order requires full native identity and still refuses conflicting offsets',()=>{
  const text='א A 11 ב';
  const makeOrder=(offsets,isolatedNumbers)=>Object.assign(offsets.map(start=>({
    text:text[start],start,end:start+1,direction:start===0||start===7?'rtl':'ltr',
  })),{base:'rtl',isolatedNumbers});
  const standard=makeOrder([7,2,4,5,0],false);
  const isolated=makeOrder([7,4,5,2,0],true);
  const native=isolated.map(({text},index)=>({text,x:10+index*10,width:8}));
  assert.equal(bindBidiGlyphLayout([standard],native),null);
  const layout=bindBidiGlyphLayout([standard,isolated],native);
  assert.equal(layout?.isolatedNumbers,true);
  assert.deepEqual(layout?.clusters.map(({start})=>start),[7,4,5,2,0]);
  assert.equal(bindBidiGlyphLayout([standard,isolated,makeOrder([7,5,4,2,0],true)],native),null);

  const ordinaryEquivalent=Object.assign([...isolated],{base:'ltr'});
  const preferred=bindBidiGlyphLayout([isolated,ordinaryEquivalent],native);
  assert.equal(preferred?.base,'ltr');
  assert.equal(preferred?.isolatedNumbers,undefined);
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
