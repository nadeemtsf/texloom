import {bidiCaretAtOffset,bidiCaretAtX} from './bidi-geometry.js';
import {caretOffset, graphemeBoundaries, sourceReader, wordDeletionBoundary} from './inline-text.js';

const mappedGraphemes=new WeakMap();
const plainProjections=new WeakMap();

function mappedBoundaries(mapped){
  const text=mapped.text??'';
  const cached=mappedGraphemes.get(mapped);
  if(cached?.text===text)return cached.boundaries;
  const boundaries=graphemeBoundaries(text);
  mappedGraphemes.set(mapped,{text,boundaries});
  return boundaries;
}

function neighboringBoundary(length,boundaries,offset,step){
  let next=offset+step;
  while(boundaries&&next>=0&&next<=length&&!boundaries.has(next))next+=step;
  return next;
}

const explicitParGap=/(?:[ \t\r]*\n)+[ \t]*\\par(?:\{\})?[ \t]*(?:\r?\n[ \t]*)+/u.source;
const blankLineGap=/(?:[ \t\r]*\n){2,}[ \t\r]*/u.source;
const paragraphGap=new RegExp('^(?:'+explicitParGap+'|'+blankLineGap+')$','u');

function adjacent(a,b,read) {
  return a.file===b.file && a.expected_source===b.expected_source && a.end<=b.start
    && !a.listItem && !b.listItem && !a.rows[0].line.originalLine && !b.rows[0].line.originalLine
    && paragraphGap.test(read(a.end,b.start));
}

function sourceSlice(index,entry) {
  const cached=index.sourceSlices?.get(entry.file);
  if(cached)return cached;
  const read=sourceReader(entry.expected_source);
  index.sourceSlices?.set(entry.file,read);
  return read;
}

export function moveRangeHead(index, position, step) {
  const {entry,offset}=position;
  if(step!==-1&&step!==1)return null;
  const boundary=mappedBoundaries(entry);
  if(!Number.isInteger(offset)||offset<0||offset>entry.text.length||boundary&&!boundary.has(offset))return null;
  const next=neighboringBoundary(entry.text.length,boundary,offset,step);
  if(next>=0&&next<=entry.text.length)return {entry,offset:next};
  const current=index.entries.indexOf(entry);
  const other=current<0?null:index.entries[current+step];
  if(!other)return null;
  const [a,b]=step<0?[other,entry]:[entry,other];
  if(!adjacent(a,b,sourceSlice(index,entry)))return null;
  return {entry:other,offset:step<0?other.text.length:0};
}

export function moveRangeWord(index, point, step) {
  const {entry,offset}=point;
  if((step!==-1&&step!==1)||!Number.isInteger(offset)||offset<0||offset>entry.text.length)return null;
  const target=wordDeletionBoundary(entry.text,offset,step<0);
  if(target!==offset)return {entry,offset:target};
  const neighbor=moveRangeHead(index,point,step);
  if(!neighbor)return null;
  return {entry:neighbor.entry,offset:wordDeletionBoundary(neighbor.entry.text,neighbor.offset,step<0)};
}

export function moveRangeRow(index, point, step, column=null) {
  if(step!==-1&&step!==1)return null;
  const {entry,offset}=point;
  const rows=entry.rows;
  const current=rows.includes(point.row)?point.row:
    rows.find(row=>row.start<=offset&&offset<=row.end);
  if(!current)return null;
  const stop=current.offsets?.findIndex(value=>value>=offset);
  const x=column??(current.clusters?bidiCaretAtOffset(current.clusters,offset,point.affinity)?.x:
    stop<0?current.stops.at(-1):current.stops[stop]);
  if(!Number.isFinite(x))return null;
  let target=rows[rows.indexOf(current)+step],targetEntry=entry;
  if(!target){
    // Reuse the logical paragraph-boundary check. Vertical motion may cross
    // a PDF page only when the source paragraphs are adjacent.
    const neighbor=moveRangeHead(index,{entry,offset:step<0?0:entry.text.length},step);
    if(!neighbor)return null;
    targetEntry=neighbor.entry;
    target=step<0?targetEntry.rows.at(-1):targetEntry.rows[0];
  }
  return rangePointAtRow(targetEntry,target,x);
}

export function rangePointAtRow(entry,row,x) {
  if(row.clusters){
    const point=bidiCaretAtX(row.clusters,x);
    return point?{entry,offset:point.offset,row,column:x,affinity:point.affinity}:null;
  }
  const boundary=mappedBoundaries(entry);
  const glyphs=mappedBoundaries(row.line);
  const allowed=i=>(!boundary||boundary.has(row.offsets[i]))&&(!glyphs||glyphs.has(i));
  const caret=caretOffset(row.stops,x,allowed);
  return caret===null?null:{entry,offset:row.offsets[caret],row,column:x};
}

export function reprojectRangePoint(index,{entry:original,offset,row:originalRow,affinity}){
  const entry=index.bySource.get(original.file)?.get(original.start);
  if(!entry||entry.end!==original.end||entry.expected_source!==original.expected_source||entry.text!==original.text||
      !Number.isInteger(offset)||offset<0||offset>entry.text.length)return null;
  const boundary=mappedBoundaries(entry);
  if(boundary&&!boundary.has(offset))return null;
  const atStop=row=>row.clusters?bidiCaretAtOffset(row.clusters,offset,affinity):row.offsets.includes(offset);
  const trailing=originalRow?.end===offset&&originalRow.start!==offset;
  const row=trailing?entry.rows.find(atStop):entry.rows.findLast(atStop);
  if(!row)return null;
  const placement=row.clusters?bidiCaretAtOffset(row.clusters,offset,affinity):null;
  return {entry,offset,row,...(placement?{affinity:placement.affinity}:{})};
}

export function inlineRangeParts(index, anchor, head) {
  const a=index.entries.indexOf(anchor.entry),b=index.entries.indexOf(head.entry);
  if(a<0||b<0)return null;
  const [start,end]=a<b||a===b&&anchor.offset<=head.offset?[anchor,head]:[head,anchor];
  const read=sourceSlice(index,start.entry);
  const parts=[];
  for(const entry of index.entries.slice(Math.min(a,b),Math.max(a,b)+1)){
    if(parts.length&&!adjacent(parts.at(-1).entry,entry,read))return null;
    const from=entry===start.entry?start.offset:0,to=entry===end.entry?end.offset:entry.text.length;
    const boundary=mappedBoundaries(entry);
    if(!Number.isInteger(from)||!Number.isInteger(to)||from<0||from>to||to>entry.text.length
      ||boundary&&(!boundary.has(from)||!boundary.has(to)))return null;
    parts.push({entry,from,to,text:entry.text.slice(from,to)});
  }
  return {parts,start,end,text:parts.map(part=>part.text).join('\n\n')};
}

const escapedProse=new Map([
  ['\\textbackslash{}','\\'],['\\textasciitilde{}','~'],['\\textasciicircum{}','^'],
  ['\\textless{}','<'],['\\textgreater{}','>'],['\\textquotesingle{}',"'"],['\\textasciigrave{}','`'],
  ['\\textendash{}','–'],['\\textemdash{}','—'],['\\textquotedblleft{}','“'],['\\textquotedblright{}','”'],
  ['{}-{}','-'],
]);

// Build source boundaries for plain PDF prose, including the single space
// TeX displays for indentation or a physical source line break.
function literalParagraphs(entry){
  if(entry.listItem||entry.rows[0]?.line.originalLine)return null;
  const {text,content,start}=entry;
  const cached=plainProjections.get(entry);
  if(cached?.text===text&&cached.content===content&&cached.start===start)return cached.paragraphs;
  const paragraphs=buildPlainProjection(entry);
  plainProjections.set(entry,{text,content,start,paragraphs});
  return paragraphs;
}

const explicitLineGap=/\\{2}\*?(?:\[[^\]\\{}%\r\n]*\])?(?:[ \t]*\r?\n[ \t]*)?/u.source;
const plainDeleteBreak=new RegExp('('+explicitParGap+'|'+blankLineGap+'|'+explicitLineGap+')','u');

function buildPlainProjection(entry){
  const shown=entry.text.split('\n');
  const raw=entry.content.split(plainDeleteBreak);
  if(raw.length!==shown.length*2-1)return null;
  const paragraphs=[];
  let start=0,editorStart=entry.start;
  for(const [i,text] of shown.entries()){
    const spelling=raw[i*2];
    if(!text)return null;
    const offsets=[0],editorOffsets=[editorStart];
    let display='',cursor=0,editorCursor=editorStart;
    for(const match of spelling.matchAll(
      /\\(?:text[A-Za-z]+\{\}|[{}%&#_$])|\{\}-\{\}|[ \t\r\n]+|[^ \t\r\n\\{}%&#_$~^\x00-\x1f\x7f]+/gu
    )){
      if(match.index!==cursor)return null;
      const token=match[0];
      if(token[0]==='\\'||token==='{}-{}'){
        const shown=escapedProse.get(token)??(token.length===2?token[1]:null);
        if(shown===null)return null;
        cursor+=token.length;
        editorCursor+=token.length;
        display+=shown;
        offsets.push(cursor);
        editorOffsets.push(editorCursor);
      }else if(/[ \t\r\n]/u.test(token[0])){
        cursor+=token.length;
        display+=' ';
        offsets.push(cursor);
        editorCursor+=token.replaceAll('\r\n','\n').length;
        editorOffsets.push(editorCursor);
      }else{
        display+=token;
        for(let j=0;j<token.length;j++){
          offsets.push(++cursor);
          editorOffsets.push(++editorCursor);
        }
      }
    }
    if(cursor!==spelling.length||display!==text)return null;
    paragraphs.push({text,offsets,editorOffsets,start});
    const gap=raw[i*2+1]??'';
    start+=spelling.length+gap.length;
    editorStart=editorCursor+gap.replaceAll('\r\n','\n').length;
  }
  return paragraphs;
}

/** Map a PDF Delete or Backspace to an exact source range. */
export function planPlainParagraphDelete(entry,{anchor,head},{key,word=false}={}){
  if(key!=='Backspace'&&key!=='Delete')return null;
  if(!Number.isInteger(anchor)||!Number.isInteger(head))return null;
  const paragraphs=literalParagraphs(entry);
  if(!paragraphs)return null;

  const collapsed=anchor===head;
  const boundary=mappedBoundaries(entry);
  if(boundary&&(!boundary.has(anchor)||!boundary.has(head)))return null;
  const edge=step=>word?wordDeletionBoundary(entry.text,head,step<0):
    neighboringBoundary(entry.text.length,boundary,head,step);
  const start=collapsed&&key==='Backspace'?edge(-1):Math.min(anchor,head);
  const end=collapsed&&key==='Delete'?edge(1):Math.max(anchor,head);
  if(start<0||end>entry.text.length||start===end||boundary&&(!boundary.has(start)||!boundary.has(end)))return null;

  let displayStart=0,first=null;
  for(let i=0;i<paragraphs.length;i++){
    const {text:paragraph,offsets,editorOffsets,start:rawStart}=paragraphs[i];
    const displayEnd=displayStart+paragraph.length;
    if(!first&&displayStart<=start&&start<=displayEnd){
      first={i,rawFrom:rawStart+offsets[start-displayStart],sourceStart:editorOffsets[start-displayStart],paragraphStart:editorOffsets[0],
        prefix:paragraph.slice(0,start-displayStart),
        row:i===0?entry.rows[0]:entry.rows.find(row=>row.start===displayStart)};
    }
    if(displayStart<=end&&end<=displayEnd){
      if(!first?.row||i-first.i>=24)return null;
      const rawTo=rawStart+offsets[end-displayStart];
      const joined=first.prefix+paragraph.slice(end-displayStart);
      // Ordinary TeX space folding would otherwise change the draft width.
      // The normal inline editor can represent intentional extra spacing.
      const lines=joined.split('\n');
      if(lines.length>24||joined&&lines.some(line=>!line.trim()||/(^ | {2,}| $)/u.test(line)))return null;
      const {sourceStart}=first,sourceEnd=editorOffsets[end-displayStart];
      const originalCaret=key==='Backspace'?sourceEnd:sourceStart;
      const right=paragraphs[i+1]?.editorOffsets[0];
      const caretAfter=joined?null:paragraphs[first.i-1]?.editorOffsets.at(-1)??
        (right===undefined?null:right-(sourceEnd-sourceStart));
      return {
        text:entry.text.slice(0,start)+entry.text.slice(end),
        joined,line:first.row.line,proofStart:first.paragraphStart,caretInParagraph:first.prefix.length,caretAfter,
        selection:{...entry,start:sourceStart,end:sourceEnd,content:entry.content.slice(first.rawFrom,rawTo)},
        separator:collapsed?{start,end}:null,
        displayRange:{start,end},
        history:{file:entry.file,
          anchor:collapsed?originalCaret:anchor<head?sourceStart:sourceEnd,
          head:collapsed?originalCaret:anchor<head?sourceEnd:sourceStart}
      };
    }
    displayStart=displayEnd+1;
  }
  return null;
}

// A native repeat key can shorten the local draft before its first exact
// deletion is compiled. Combine it only when the caret and both source
// edges identify one contiguous deletion.
export function extendPlainParagraphDelete(entry,previous,draft,selection){
  if(draft===previous.text||!selection||selection.anchor!==selection.head)return previous;
  const start=selection.head,end=start+entry.text.length-draft.length;
  const prior=previous.displayRange;
  if(!Number.isInteger(start)||start<0||start>prior.start||end<prior.end||end>entry.text.length||
    draft!==entry.text.slice(0,start)+entry.text.slice(end))return previous;
  const extended=planPlainParagraphDelete(entry,{anchor:start,head:end},{key:'Delete'});
  return extended?{...extended,history:previous.history}:previous;
}

/** Use one exact source deletion for a range that spans mapped plain passages
    or a paragraph separator at the caret. The native planner still confirms
    that the joined passage is editable and that its PDF proof is equivalent. */
export function planAdjacentPdfDelete(index,{anchor,head},{key,word=false}={}){
  if(!index||(key!=='Backspace'&&key!=='Delete'))return null;
  const collapsed=anchor.entry===head.entry&&anchor.offset===head.offset;
  if(collapsed){
    const step=key==='Backspace'?-1:1;
    const point=word?moveRangeWord(index,head,step):moveRangeHead(index,head,step);
    if(!point||point.entry===head.entry)return null;
    head=point;
  }
  const range=inlineRangeParts(index,anchor,head);
  if(!range||range.parts.length<2)return null;
  const first=range.start.entry,last=range.end.entry;
  const pageJoin=first.page!==last.page;
  const lastFirstRow=first.text.lastIndexOf('\n')+1;
  const firstLastRow=last.text.indexOf('\n');
  if(pageJoin&&(range.parts.length!==2||last.page!==first.page+1||range.start.offset<lastFirstRow||
      firstLastRow>=0&&range.end.offset>firstLastRow))return null;
  const rows=[];
  let text='',anchorOffset=null,headOffset=null;
  for(const {entry} of range.parts){
    if((!pageJoin&&entry.page!==first.page)||entry.multiPage||entry.readOnly||!literalParagraphs(entry))return null;
    if(text)text+='\n';
    const start=text.length;
    if(entry===anchor.entry)anchorOffset=start+anchor.offset;
    if(entry===head.entry)headOffset=start+head.offset;
    text+=entry.text;
    rows.push(...entry.rows.map(row=>({...row,start:row.start+start})));
  }
  if(text.length>4096)return null;
  const content=sourceSlice(index,first)(first.start,last.end);
  const entry={...first,end:last.end,text,content,rows};
  const deletion=planPlainParagraphDelete(entry,{anchor:anchorOffset,head:headOffset},{key});
  if(!deletion)return null;
  if(pageJoin)deletion.endPage=last.page;
  // Undo restores the original collapsed caret or the direction of the range.
  if(collapsed){
    const position=key==='Backspace'?deletion.selection.end:deletion.selection.start;
    deletion.history={file:entry.file,anchor:position,head:position};
  }
  return {deletion,entry};
}


/** Locate a checked reflow by the exact start of the authored paragraph. */
export function exactPdfParagraph(index,file,start,text){
  let result=null;
  for(const entry of index.entries){
    if(entry.file!==file||entry.readOnly||entry.multiPage||entry.start>start||entry.end<start)continue;
    const paragraphs=literalParagraphs(entry);
    if(!paragraphs)continue;
    let offset=0;
    for(const paragraph of paragraphs){
      if(paragraph.editorOffsets[0]===start&&paragraph.text===text){
        if(result)return null;
        result={entry,offset};
      }
      offset+=paragraph.text.length+1;
    }
  }
  return result;
}

/** Reproject a saved selection from exact editor offsets onto a new PDF view. */
export function literalPdfHistoryRange(index,selection){
  if(!index||selection.secondary?.length)return null;
  const point=position=>{
    let matched=null;
    for(const entry of index.entries){
      if(entry.file!==selection.file||position<entry.start||position>entry.end||entry.readOnly)continue;
      const paragraphs=literalParagraphs(entry);
      if(!paragraphs)continue;
      let start=0,offset=null;
      for(const {text,editorOffsets} of paragraphs){
        const index=editorOffsets.indexOf(position);
        if(index>=0){offset=start+index;break}
        start+=text.length+1;
      }
      const boundaries=mappedBoundaries(entry);
      if(offset===null||boundaries&&!boundaries.has(offset))continue;
      if(matched)return null;
      matched={entry,offset};
    }
    return matched;
  };
  const anchor=point(selection.anchor);
  const head=selection.anchor===selection.head?anchor:point(selection.head);
  const range=anchor&&head&&inlineRangeParts(index,anchor,head);
  return range?{anchor,head,range}:null;
}
