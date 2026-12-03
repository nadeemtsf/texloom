import {bidiCaretAtOffset,bidiCaretAtX} from './bidi-geometry.js';
import {caretOffset, graphemeBoundaries, sourceReader, wordDeletionBoundary} from './inline-text.js';

const mappedGraphemes=new WeakMap();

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

function adjacent(a,b,read) {
  return a.file===b.file && a.expected_source===b.expected_source && a.end<=b.start
    && !a.listItem && !b.listItem && !a.rows[0].line.originalLine && !b.rows[0].line.originalLine
    && /^(?:[ \t\r]*\n){2,}[ \t\r]*$/u.test(read(a.end,b.start));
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
