// Map the text that TeX actually painted to UTF-16 positions in the native
// source projection. Each offset is a caret boundary, including soft wraps.
const space = character => character === ' ' || character === '\t' || character === '\u00a0';
const whitespace = character => space(character) || character === '\n';
const ligatures = {'ﬀ':'ff','ﬁ':'fi','ﬂ':'fl','ﬃ':'ffi','ﬄ':'ffl'};
const quotes = {'’':"'", '‘':'`'};

const graphemeSegmenter=new Intl.Segmenter(undefined,{granularity:'grapheme'});
const wordSegmenter=new Intl.Segmenter(undefined,{granularity:'word'});

export function graphemeBoundaries(text){
  if(!/[^\x00-\x7f]|\r\n/u.test(text))return null;
  const boundaries=new Set([text.length]);
  for(const {index} of graphemeSegmenter.segment(text))boundaries.add(index);
  return boundaries.size===text.length+1?null:boundaries;
}

export function wordRangeAt(text,offset,boundaries=graphemeBoundaries(text)){
  if(!Number.isInteger(offset)||offset<0||offset>=text.length)return null;
  const word=wordSegmenter.segment(text).containing(offset);
  if(!word?.isWordLike)return null;
  const start=word.index,end=start+word.segment.length;
  if(boundaries&&(!boundaries.has(start)||!boundaries.has(end)))return null;
  return {start,end};
}

// Compare canonical spelling at grapheme boundaries and carry the authored
// UTF-16 positions through normalization in both directions.
function canonicalProjection(raw){
  const text=raw.normalize('NFC');
  if(text===raw)return {text};
  const toRaw=[0],fromRaw=[0];
  let normalizedOffset=0;
  for(const {segment,index} of graphemeSegmenter.segment(raw)){
    const normalized=segment.normalize('NFC'),same=normalized===segment;
    for(let n=0;n<normalized.length;n++)toRaw[normalizedOffset+n]=index+(same?n:0);
    for(let n=0;n<segment.length;n++)fromRaw[index+n]=normalizedOffset+(same?n:0);
    normalizedOffset+=normalized.length;
  }
  toRaw[normalizedOffset]=raw.length;
  fromRaw[raw.length]=normalizedOffset;
  return {text,toRaw,fromRaw};
}

function initialKey(text) {
  const first = (text ?? '').trimStart()[0];
  return (ligatures[first] || quotes[first] || first)?.[0];
}

// Native ranges use the editor's normalized offsets. The expected bytes must
// still match the original source, including a BOM and CRLF line endings.
function sourceReader(source) {
  const bom=Number(source.startsWith('\uFEFF'));
  const breaks=Array.from(source.matchAll(/\r\n/gu),(match,i)=>match.index-bom-i);
  const raw=offset=>{
    let lo=0,hi=breaks.length;
    while(lo<hi){const mid=(lo+hi)>>>1;if(breaks[mid]<offset)lo=mid+1;else hi=mid}
    return bom+offset+lo;
  };
  return (start,end)=>source.slice(raw(start),raw(end));
}

export function inlineRows(lines,text,first=0){
  return matchRows(lines,lines.map(line=>canonicalProjection(line.text||'')),canonicalProjection(text),first);
}

function matchRows(lines,rendered,source,first,title=null){
  const {text,toRaw}=source;
  let index = 0;
  const rows = [];
  for (let n = first; n < lines.length; n++) {
    const line=n===first&&title?title.line:lines[n];
    const {text:visible,fromRaw}=n===first&&title?title.rendered:rendered[n];
    if (!visible) return null;
    while (whitespace(text[index])) index++;
    const start = index, offsets = [start];
    for (let col = 0; col < visible.length; col++) {
      const char = visible[col], literal = ligatures[char] || char;
      if (space(char)) {
        // PDF.js sometimes splits a word at a font change. The geometry
        // groups the runs with a synthetic space; it has no source offset.
        while (space(text[index])) index++;
      } else if (quotes[char] && text[index] === quotes[char]) {
        index++;
      } else if (text.startsWith(literal,index)) {
        index += literal.length;
      } else if (!(char === '-' && col === visible.length-1 && n+1 < lines.length
        && /\p{L}/u.test(text[index] || ' '))) return null;
      offsets.push(index);
    }
    const columns=fromRaw?fromRaw.map(offset=>offsets[offset]):offsets;
    rows.push({line,start:toRaw?.[start]??start,end:toRaw?.[index]??index,
      offsets:toRaw?columns.map(offset=>toRaw[offset]):columns});
    let next = index;
    while (whitespace(text[next])) next++;
    if (next === text.length) return rows;
    if (next === index && !line.text.endsWith('-')) return null;
  }
  return null;
}

const listLabel=/^(?:\d+\.|[•·∙‧▪◦–−∗\u0088])$/u;
const joinedListLabel=/^(\s*(?:\d+\.|[•·∙‧▪◦–−∗\u0088])\s+)(\S[\s\S]*)$/u;

function withoutLeadingLabel(line,measure){
  const counter=line.runs?.[0];
  if(typeof counter?.text!=='string')return null;
  const label=counter.text.trim();
  const heading=/^\d+(?:\.\d+)*\.?$/u.test(label);
  let list=listLabel.test(label);
  let runs=line.runs.slice(1);
  let joined=false;
  if((heading||list)&&runs.length){
    if(runs[0].x<=counter.x+counter.width)return null;
  }else{
    // PDF.js can combine a list label and the item text into one font run.
    const match=joinedListLabel.exec(counter.text);
    if(!match)return null;
    const x=measuredCaretStops({runs:[counter]},measure)[match[1].length];
    const width=counter.x+counter.width-x;
    if(!(width>0))return null;
    runs.unshift({...counter,text:match[2],x,width});
    list=true;
    joined=true;
  }
  const x=runs[0].x;
  const right=Math.max(...runs.map(run=>run.x+run.width));
  return {heading,list,joined,line:{...line,x,width:right-x,text:runs.map(run=>run.text).join(' '),runs,originalLine:line}};
}

function alignWrappedListLabel(rows){
  const [first,second]=rows;
  if(!second)return;
  const line=first.line,x=second.line.x,run=line.runs[0],right=run.x+run.width;
  // For a merged PDF run the first body position is estimated. An aligned
  // continuation supplies the measured text column of the same item.
  if(x<=line.originalLine.x||x>=right||Math.abs(x-line.x)>line.height||
      rows.slice(2).some(row=>Math.abs(row.line.x-x)>0.5))return;
  first.line={...line,x,width:line.x+line.width-x,runs:[{...run,x,width:right-x},...line.runs.slice(1)]};
}

const wordKey=word=>word.replace(/[ﬀﬁﬂﬃﬄ]/gu,char=>ligatures[char]).normalize('NFC');
const initialWord=text=>text.match(/^[\p{L}\p{N}\p{M}]+/u)?.[0];

function clipLineStart(line,offset,measure){
  const runs=line.runs||[line];
  let start=0;
  for(const [index,run] of runs.entries()){
    const end=start+run.text.length;
    if(offset>=start&&offset<end){
      const x=measuredCaretStops(line,measure)[offset],width=run.x+run.width-x;
      if(!(width>0))return null;
      const text=line.text.slice(offset);
      return {...line,text,x,width:line.x+line.width-x,originalLine:line,prefixLength:offset,
        runs:[{...run,x,width,text:run.text.slice(offset-start)},...runs.slice(index+1)]};
    }
    start=end+1; // groupTextRuns joins font runs with one synthetic space.
  }
  return null;
}

export function buildInlineIndex(view, groups, sources, measure=null) {
  const byLine = new Map(), bySource = new Map(), entries=[];
  const lines = (view.pages || []).flatMap(page=>
    ('inlineReason' in page?page.inlineReason:page.selectionReason)?[]:page.lines);
  const rendered=lines.map(line=>canonicalProjection(line.text||''));
  const byInitial = new Map(),labelledByInitial=new Map();
  const continuationStarts=new Map();
  for(const {primary,paragraphs} of groups){
    for(const range of [primary,...paragraphs]){
      const word=range.partial_start&&initialWord(range.text);
      if(word)continuationStarts.set(wordKey(word),[]);
    }
  }
  for (const [index,projection] of rendered.entries()) {
    const initial = initialKey(projection.text);
    if (!byInitial.has(initial)) byInitial.set(initial,[]);
    byInitial.get(initial).push(index);
    if(continuationStarts.size){
      for(const token of (lines[index].text||'').matchAll(/[\p{L}\p{N}\p{M}]+/gu)){
        if(token.index>0&&space(lines[index].text[token.index-1]))
          continuationStarts.get(wordKey(token[0]))?.push({index,offset:token.index});
      }
    }
    const labelled=withoutLeadingLabel(lines[index],measure);
    if(labelled){
      const body=canonicalProjection(labelled.line.text),key=initialKey(body.text);
      if(!labelledByInitial.has(key))labelledByInitial.set(key,[]);
      labelledByInitial.get(key).push({n:index,...labelled,rendered:body});
    }
  }
  const matchText=(flow,text,literalPunctuation)=>{
    const source=canonicalProjection(text),result=[];
    const initial=initialKey(source.text);
    const add=(n,title=null)=>{
      const rows=matchRows(lines,rendered,source,n,title);
      if(!rows||rows.some(row=>row.line.page!==lines[n].page))return;
      if(title?.offset){
        const clipped=clipLineStart(lines[n],title.offset,measure);
        if(!clipped)return;
        rows[0].line=clipped;
      }
      if(flow.list_item&&title?.joined)alignWrappedListLabel(rows);
      result.push({n,end:n+rows.length,rows,text,literalPunctuation});
    };
    if(!flow.list_item)for(const n of byInitial.get(initial)||[])add(n);
    if(flow.partial_start){
      const word=initialWord(text);
      for(const {index,offset} of word&&continuationStarts.get(wordKey(word))||[]){
        const line=lines[index],text=line.text.slice(offset);
        add(index,{line:{...line,text},rendered:canonicalProjection(text),offset});
      }
      result.sort((a,b)=>a.n-b.n);
    }
    if(flow.numbered_heading===true||flow.list_item===true){
      for(const labelled of labelledByInitial.get(initial)||[]){
        if((flow.numbered_heading&&labelled.heading)||(flow.list_item&&labelled.list))add(labelled.n,labelled);
      }
      result.sort((a,b)=>a.n-b.n);
    }
    return result;
  };
  const match=flow=>{
    if(flow.literal_text===undefined)return matchText(flow,flow.text,undefined);
    // Both readings belong to the same source range. Resolve their locations
    // together so a standard-font copy cannot hide an ambiguous literal copy.
    return [...matchText(flow,flow.text,false),...matchText(flow,flow.literal_text,true)]
      .sort((a,b)=>a.n-b.n);
  };
  const candidates=groups.flatMap(({file,primary,paragraphs})=>{
    const options=match(primary);
    if(options.length)return [{file,flow:primary,options}];
    return paragraphs.map(flow=>({file,flow,primary,options:match(flow)}));
  });
  const matches=candidates.map(item=>item.options);
  // Reading order resolves repeated occurrences when the entire sequence has
  // a unique alignment. Keep ambiguous rendered copies out of the index.
  const earliest=[],latest=[];
  let lower=0,upper=lines.length;
  for (const options of matches) {
    const first=options.find(m=>m.n>=lower);
    earliest.push(first);
    if(first) lower=first.end;
  }
  for (let i=matches.length-1;i>=0;i--) {
    const last=matches[i].findLast(m=>m.end<=upper);
    latest[i]=last;
    if(last) upper=last.n;
  }
  const slices=new Map();
  for (const [i,{file,flow,primary}] of candidates.entries()) {
    if (!earliest[i] || earliest[i]!==latest[i]) continue;
    const {rows,text,literalPunctuation}=earliest[i];
    const entry={file,kind:'source',start:flow.range[0],end:flow.range[1],content:flow.expected,
      expected_source:sources[file],text,rows,page:rows[0].line.page,literalPunctuation,
      ...(flow.list_item ? {listItem:true} : {}),
      ...(flow.ordinary_bullet ? {ordinaryBullet:true} : {})};
    // A page break can split a source flow, but adjacent paragraphs on either
    // page still share an editable passage when both mappings are unique.
    const previous=entries.at(-1);
    if(primary&&previous&&candidates[i-1]?.primary===primary&&earliest[i-1]?.end===earliest[i].n&&
        previous.file===file&&previous.page===entry.page&&
        (previous.literalPunctuation===undefined||literalPunctuation===undefined||
          previous.literalPunctuation===literalPunctuation)){
      if(!slices.has(file))slices.set(file,sourceReader(sources[file]));
      const source=slices.get(file),gap=source(previous.end,entry.start);
      if(/^[\t \r\n]*$/u.test(gap)&&gap.split('\n').length>=3){
        const shift=previous.text.length+1;
        previous.text+='\n'+entry.text;
        previous.end=entry.end;
        previous.literalPunctuation??=literalPunctuation;
        previous.content=source(previous.start,entry.end);
        previous.rows.push(...rows.map(row=>({...row,start:row.start+shift,end:row.end+shift,
          offsets:row.offsets.map(offset=>offset+shift)})));
        continue;
      }
    }
    entries.push(entry);
  }
  for(const entry of entries){
    const {file,rows}=entry;
    if(!bySource.has(file))bySource.set(file,new Map());
    bySource.get(file).set(entry.start,entry);
    for(const row of rows) {
      row.stops=measuredCaretStops(row.line,measure);
      byLine.set(row.line.originalLine||row.line,{entry,row});
    }
  }
  return {byLine,bySource,entries};
}

export function findInlineFlow(view,policy) {
  const entry=view.inlineIndex?.bySource.get(policy.file)?.get(policy.start);
  if(entry && entry.text===policy.text)
    return {page:view.pages.find(p=>p.number===entry.page),rows:entry.rows,entry};
  throw Error('The typeset result could not be matched to the edited passage.');
}

// Only transfer an insertion at the split point. The rest of the draft
// still refers to the original item until the private compile has finished.
export function insertedAtInlineChange(original, draft, at) {
  const before = original.slice(0, at), after = original.slice(at);
  if (draft.length < original.length || !draft.startsWith(before) || !draft.endsWith(after))
    return null;
  return draft.slice(at, draft.length - after.length);
}

export function precedingBullet(index, entry) {
  const position = index.entries.indexOf(entry);
  const first = position > 0 ? index.entries[position - 1] : null;
  if (!first?.ordinaryBullet || !entry.ordinaryBullet || first.file !== entry.file || first.page !== entry.page
      || first.expected_source !== entry.expected_source
      || first.content !== first.text || entry.content !== entry.text)
    return null;
  const read = sourceReader(entry.expected_source);
  if (!/^[ \t\r\n]+\\item[ \t\r\n]+$/u.test(read(first.end, entry.start))) return null;
  return {first, selection:{...first, end:entry.end, content:read(first.start,entry.end)}};
}

export function findSplitBullet(view, policy) {
  const {entry} = findInlineFlow(view, policy);
  const second = view.inlineIndex.bySource.get(policy.file)?.get(policy.secondStart);
  if (entry.ordinaryBullet && second?.ordinaryBullet && second.page === entry.page
      && second.file === entry.file && second.text === policy.second)
    return {page:view.pages.find(page=>page.number===second.page), entry:second};
  throw Error('Both bullet items need a unique mapping on the same page.');
}

export function measuredCaretStops(line,measure) {
  if(line.prefixLength)return measuredCaretStops(line.originalLine,measure).slice(line.prefixLength);
  // Use the individual PDF font and width of each run, including mixed style.
  const stops=[];
  for(const run of line.runs || [line]) {
    const text=run.text??line.text,x=run.x??line.x,width=run.width??line.width;
    stops.push(x);
    if(measure) measure.font=run.size+'px '+(run.font?JSON.stringify(run.font)+', serif':'serif');
    const advance=s=>measure?.measureText(s).width??s.length,total=advance(text)||1;
    for(let i=1;i<=text.length;i++) stops.push(x+width*advance(text.slice(0,i))/total);
  }
  return stops;
}

export function caretOffset(stops,x,allowed=null) {
  if(!Number.isFinite(x)||!stops.length)return null;
  let right=stops.findIndex(stop=>stop>x);
  if(right<0)right=stops.length;
  let left=right-1;
  if(allowed){
    while(left>=0&&!allowed(left))left--;
    while(right<stops.length&&!allowed(right))right++;
  }
  if(left<0)return right<stops.length?right:null;
  if(right===stops.length)return left;
  return x-stops[left]<=stops[right]-x?left:right;
}
