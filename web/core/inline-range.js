import {buildPlainProjection,literalParagraphSourceOffset,paragraphGap} from './inline-plain-source.js';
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

function isMappedBoundary(entry,offset,boundaries=mappedBoundaries(entry)){
  return Number.isInteger(offset)&&offset>=0&&offset<=entry.text.length&&(!boundaries||boundaries.has(offset));
}

function neighboringBoundary(length,boundaries,offset,step){
  let next=offset+step;
  while(boundaries&&next>=0&&next<=length&&!boundaries.has(next))next+=step;
  return next;
}

function adjacent(a,b,read) {
  return a.file===b.file && a.expected_source===b.expected_source && a.end<=b.start
    && !a.listItem && !b.listItem && !a.fragment && !b.fragment && !a.rows[0].line.originalLine && !b.rows[0].line.originalLine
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
  if(!isMappedBoundary(entry,offset,boundary))return null;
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
  const {offset}=point;
  let entry=point.entry;
  if((step!==-1&&step!==1)||!isMappedBoundary(entry,offset))return null;
  let target=wordDeletionBoundary(entry.text,offset,step<0);
  if(target===offset){
    const neighbor=moveRangeHead(index,point,step);
    if(!neighbor)return null;
    entry=neighbor.entry;
    target=wordDeletionBoundary(entry.text,neighbor.offset,step<0);
  }
  return isMappedBoundary(entry,target)?{entry,offset:target}:null;
}

export function moveRangeRow(index, point, step, column=null) {
  if(step!==-1&&step!==1)return null;
  const {entry,offset}=point;
  if(!isMappedBoundary(entry,offset))return null;
  const rows=entry.rows;
  const rowIndex=point.row?rows.indexOf(point.row):
    rows.findIndex(row=>rangeCaretStop(row,offset,point.affinity));
  if(rowIndex<0)return null;
  const stop=rangeCaretStop(rows[rowIndex],offset,point.affinity);
  // A carried column affects the destination only. It cannot establish the
  // origin when the row lacks the requested caret or bidi affinity.
  if(!stop)return null;
  const x=column??stop.x;
  if(!Number.isFinite(x))return null;
  let target=rows[rowIndex+step],targetEntry=entry;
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
    return point&&isMappedBoundary(entry,point.offset)?{entry,offset:point.offset,row,column:x,affinity:point.affinity}:null;
  }
  const boundary=mappedBoundaries(entry);
  const glyphs=mappedBoundaries(row.line);
  const allowed=i=>(!boundary||boundary.has(row.offsets[i]))&&(!glyphs||glyphs.has(i));
  const caret=caretOffset(row.stops,x,allowed);
  return caret===null?null:{entry,offset:row.offsets[caret],row,column:x};
}

function rangeCaretStop(row,offset,affinity){
  if(row.clusters){
    const stop=bidiCaretAtOffset(row.clusters,offset,affinity);
    return stop&&Number.isFinite(stop.x)&&(affinity==null||affinity===stop.affinity)?stop:null;
  }
  const x=row.stops?.[row.offsets.indexOf(offset)];
  return affinity==null&&Number.isFinite(x)?{x}:null;
}

export function currentRangeCaret(index,{entry,offset,row,affinity}){
  if(index?.bySource?.get(entry.file)?.get(entry.start)!==entry||!isMappedBoundary(entry,offset))return null;
  const rows=row?(entry.rows.includes(row)?[row]:[]):entry.rows;
  for(const candidate of rows){
    const stop=rangeCaretStop(candidate,offset,affinity);
    if(stop)return {row:candidate,x:stop.x,affinity:stop.affinity};
  }
  return null;
}

function bidiEdgeCluster(row,offset,affinity){
  if(affinity!=='leading'&&affinity!=='trailing')return null;
  return row?.clusters?.find(cluster=>(affinity==='leading'?cluster.start:cluster.end)===offset)??null;
}

function matchesBidiStop(row,offset,{start,end,direction,text,affinity}){
  const cluster=bidiEdgeCluster(row,offset,affinity);
  return cluster&&cluster.start===start&&cluster.end===end&&cluster.direction===direction&&cluster.text===text&&
    rangeCaretStop(row,offset,affinity);
}

export function provenBidiCaret(index,point){
  const {offset,affinity}=point;
  const placement=affinity&&currentRangeCaret(index,point);
  const cluster=placement&&bidiEdgeCluster(placement.row,offset,affinity);
  if (!cluster?.text) return null;
  const { start, end, direction, text } = cluster;
  return { start, end, direction, text, affinity };
}

export function restoreProvenBidiCaret(index,{entry,offset},proof){
  const rows=entry.rows.filter(row=>matchesBidiStop(row,offset,proof));
  if(rows.length!==1)return null;
  const point={entry,offset,row:rows[0],affinity:proof.affinity};
  return currentRangeCaret(index,point)?point:null;
}

export function reprojectRangePoint(index,point){
  const {file,start}=point.entry;
  return reprojectRangePointInEntry(index.bySource.get(file)?.get(start),point);
}

export function reprojectRangePointInEntry(entry,{entry:original,offset,row:originalRow,affinity}){
  if(!entry||entry.file!==original.file||entry.start!==original.start||entry.end!==original.end||
      entry.expected_source!==original.expected_source||entry.text!==original.text||
      !isMappedBoundary(entry,offset))return null;
  // Affinity names an edge of an authored cluster. A match must keep that
  // cluster and its direction, even when its physical position has moved.
  const originalCluster=affinity!=null&&original.rows.includes(originalRow)&&
    bidiEdgeCluster(originalRow,offset,affinity);
  if(affinity!=null&&(!originalCluster||!rangeCaretStop(originalRow,offset,affinity)))return null;
  const atStop=row=>{
    if(affinity==null)return row.clusters?rangeCaretStop(row,offset):row.offsets.includes(offset);
    return matchesBidiStop(row,offset,{...originalCluster,affinity});
  };
  const trailing=originalRow?.end===offset&&originalRow.start!==offset;
  const row=trailing?entry.rows.find(atStop):entry.rows.findLast(atStop);
  if(!row)return null;
  const placement=row.clusters?rangeCaretStop(row,offset,affinity):null;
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

// Build source boundaries for plain PDF prose, including the single space
// TeX displays for indentation or a physical source line break.
function literalParagraphs(entry){
  if(entry.listItem||entry.fragment||entry.rows[0]?.line.originalLine)return null;
  const {text,content,start}=entry;
  const cached=plainProjections.get(entry);
  if(cached?.text===text&&cached.content===content&&cached.start===start&&cached.literalPunctuation===entry.literalPunctuation)return cached.paragraphs;
  const paragraphs=buildPlainProjection(entry);
  plainProjections.set(entry,{text,content,start,paragraphs,literalPunctuation:entry.literalPunctuation});
  return paragraphs;
}

/** Map a PDF Delete or Backspace to an exact source range. */
export function planPlainParagraphDelete(entry,selection,options){
  return planPlainParagraphChange(entry,selection,options);
}

export function planPlainParagraphChange(entry,{anchor,head},{key,word=false,replacement=''}={}){
  if(!Number.isInteger(anchor)||!Number.isInteger(head))return null;
  const split=key==='Enter';
  if(split)replacement='\n';
  else if(replacement.length>4096||/[\x00-\x09\x0b-\x1f\x7f-\x9f]/u.test(replacement)||
      replacement.split('\n').length>2||!replacement&&key!=='Backspace'&&key!=='Delete')return null;
  const paragraphs=literalParagraphs(entry);
  if(!paragraphs)return null;

  const collapsed=anchor===head;
  const boundary=mappedBoundaries(entry);
  if(boundary&&(!boundary.has(anchor)||!boundary.has(head)))return null;
  const edge=step=>word?wordDeletionBoundary(entry.text,head,step<0):
    neighboringBoundary(entry.text.length,boundary,head,step);
  let start=collapsed&&key==='Backspace'?edge(-1):Math.min(anchor,head);
  let end=collapsed&&key==='Delete'?edge(1):Math.max(anchor,head);
  if(split){
    while(entry.text[start-1]===' ')start--;
    while(entry.text[end]===' ')end++;
  }
  if(start<0||end>entry.text.length||start===end&&!replacement||boundary&&(!boundary.has(start)||!boundary.has(end)))return null;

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
      if(!first?.row||i-first.i>=24||split&&i!==first.i)return null;
      const rawTo=rawStart+offsets[end-displayStart];
      const joined=first.prefix+replacement+paragraph.slice(end-displayStart);
      // Ordinary TeX space folding would otherwise change the draft width.
      // The normal inline editor can represent intentional extra spacing.
      const lines=joined.split('\n');
      if(lines.length>24||joined&&lines.some(line=>!line.trim()||/(^ | {2,}| $)/u.test(line)))return null;
      const {sourceStart}=first,sourceEnd=editorOffsets[end-displayStart];
      const originalCaret=key==='Backspace'?sourceEnd:sourceStart;
      const right=paragraphs[i+1]?.editorOffsets[0];
      const caretAfter=joined?null:paragraphs[first.i-1]?.editorOffsets.at(-1)??
        (right===undefined?null:right-(sourceEnd-sourceStart));
      const history=split?{anchor:editorOffsets[anchor-displayStart],head:editorOffsets[head-displayStart]}:
        {anchor:collapsed?originalCaret:anchor<head?sourceStart:sourceEnd,
          head:collapsed?originalCaret:anchor<head?sourceEnd:sourceStart};
      return {
        text:entry.text.slice(0,start)+replacement+entry.text.slice(end),
        joined,replacement,line:first.row.line,proofStart:first.paragraphStart,caretInParagraph:first.prefix.length,caretAfter,
        selection:{...entry,start:sourceStart,end:sourceEnd,content:entry.content.slice(first.rawFrom,rawTo)},
        separator:collapsed&&!replacement?{start,end}:null,
        displayRange:{start,end},
        history:{file:entry.file,...history}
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
  if(previous.replacement||draft===previous.text||!selection||selection.anchor!==selection.head)return previous;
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


export function tailPdfParagraph(entry){
  const parts=literalParagraphs(entry),part=parts?.at(-1),preceding=parts?.at(-2);
  if(!part||preceding&&entry.content.slice(preceding.start+preceding.offsets.at(-1),part.start).startsWith('\\\\'))return null;
  const displayStart=entry.text.length-part.text.length;
  const row=entry.rows.find(row=>row.start===displayStart);
  if(!row)return null;
  const start=part.editorOffsets[0],end=part.editorOffsets.at(-1);
  return {selection:{...entry,start,end,content:entry.content.slice(part.start)},text:part.text,line:row.line};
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

export function exactPdfParagraphSplit(index,file,firstStart,secondStart,firstText,secondText){
  const first=exactPdfParagraph(index,file,firstStart,firstText);
  const second=exactPdfParagraph(index,file,secondStart,secondText);
  if(!first||!second||second.entry.page<first.entry.page||second.entry.page>first.entry.page+1)return null;
  return second;
}

/** Return the authored editor position for a verified literal PDF caret. */
export function sourceCaretForPdfPoint(point){
  const {entry,offset}=point;
  if(!isMappedBoundary(entry,offset))return null;
  const ordinary=!entry.listItem&&!entry.fragment&&entry.headingAfter===undefined;
  const paragraphs=ordinary?literalParagraphs(entry):buildPlainProjection(entry);
  if(!paragraphs&&ordinary&&entry.generatedAnchors?.length&&!entry.rows[0]?.line.originalLine){
    const position=literalParagraphSourceOffset(entry,offset);
    return position===null?null:{file:entry.file,position};
  }
  let remaining=offset;
  for(const {text,editorOffsets} of paragraphs||[]){
    const position=editorOffsets[remaining];
    if(position!==undefined)return {file:entry.file,position};
    remaining-=text.length+1;
  }
  // SyncTeX can point at the command definition instead of this argument.
  return entry.fragment?{file:entry.file,position:entry.start}:null;
}

/** A generated value can link to its use site after SyncTeX confirms its line. */
export function generatedSourceUseAtRow(entry,row,x){
  if(!entry.generatedAnchors||!row.offsets||!row.stops)return null;
  for(const [from,to,position] of entry.generatedAnchors){
    if(from>=row.end||to<=row.start)continue;
    const start=row.offsets.indexOf(Math.max(from,row.start));
    const end=row.offsets.indexOf(Math.min(to,row.end));
    // Use glyph geometry instead of the nearest caret. That caret can be on
    // the near side of this span while the click was in the neighboring glyph.
    if(start>=0&&end>start&&x>=row.stops[start]&&x<row.stops[end])return position;
  }
  return null;
}

/** Reproject a saved selection from exact editor offsets onto a new PDF view. */
export function literalPdfHistoryRange(index,selection){
  if(!index||selection.secondary?.length)return null;
  const point=position=>{
    let matched=null;
    for(const entry of index.entries){
      if(entry.file!==selection.file||position<entry.start||position>entry.end||entry.readOnly||entry.repeatedText)continue;
      const paragraphs=entry.listItem||entry.headingAfter!==undefined?
        buildPlainProjection(entry):literalParagraphs(entry);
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
