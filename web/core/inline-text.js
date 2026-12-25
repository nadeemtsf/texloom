import {buildPlainProjection} from './inline-plain-source.js';
import {bindFragments} from './inline-fragments.js';
import {bidiNumberSpans,bindBidiGlyphLayout,measureBidiOrders,normalizedDisplay,rtlAdvances} from './bidi-geometry.js';

// Map the text that TeX actually painted to UTF-16 positions in the native
// source projection. Each offset is a caret boundary, including soft wraps.
const space = character => character === ' ' || character === '\t' || character === '\u00a0';
const whitespace = character => space(character) || character === '\n';
const ligatures = {'ﬀ':'ff','ﬁ':'fi','ﬂ':'fl','ﬃ':'ffi','ﬄ':'ffl'};
const quotes = {'’':"'", '‘':'`'};
// Calibri and similar fonts paint an ordinary hyphen as one of these.
const hyphen = /^[-\u2010\u2011]$/u;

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

/** Walk in logical order to the closest word edge used by an edit command. */
export function wordDeletionBoundary(text,offset,backward){
  const words=wordSegmenter.segment(text);
  for(let i=backward?offset-1:offset;i>=0&&i<text.length;){
    const part=words.containing(i);
    const edge=backward?part.index:part.index+part.segment.length;
    if(part.isWordLike)return edge;
    i=backward?edge-1:edge;
  }
  return backward?0:text.length;
}

const canonicalSpelling=text=>text.normalize('NFC');

// Compare canonical spelling at grapheme boundaries and carry the authored
// UTF-16 positions through normalization in both directions.
export function canonicalProjection(raw,normalize=canonicalSpelling){
  const text=normalize(raw);
  if(text===raw)return {text};
  const toRaw=[0],fromRaw=[0];
  let normalizedOffset=0;
  for(const {segment,index} of graphemeSegmenter.segment(raw)){
    const normalized=normalize(segment),same=normalized===segment;
    for(let n=0;n<normalized.length;n++)toRaw[normalizedOffset+n]=index+(same?n:0);
    for(let n=0;n<segment.length;n++)fromRaw[index+n]=normalizedOffset+(same?n:0);
    normalizedOffset+=normalized.length;
  }
  toRaw[normalizedOffset]=raw.length;
  fromRaw[raw.length]=normalizedOffset;
  return {text,toRaw,fromRaw};
}

export function initialKey(text) {
  const first = (text ?? '').trimStart()[0];
  return (ligatures[first] || quotes[first] || first)?.[0];
}

// Native ranges use the editor's normalized offsets. The expected bytes must
// still match the original source, including a BOM and CRLF line endings.
export function sourceReader(source) {
  const bom=Number(source.startsWith('\uFEFF'));
  const breaks=Array.from(source.matchAll(/\r\n/gu),(match,i)=>match.index-bom-i);
  const raw=offset=>{
    let lo=0,hi=breaks.length;
    while(lo<hi){const mid=(lo+hi)>>>1;if(breaks[mid]<offset)lo=mid+1;else hi=mid}
    return bom+offset+lo;
  };
  return (start,end)=>source.slice(raw(start),raw(end));
}

export const displayProjection=text=>canonicalProjection(text,normalizedDisplay);

/** Match one rendered character. Return the next source offset, or -1. */
export function characterEnd(visible,column,text,index){
  const char=visible[column],literal=ligatures[char]||char;
  if(space(char)){
    // PDF.js sometimes splits a word at a font change. The geometry
    // groups the runs with a synthetic space; it has no source offset.
    while(space(text[index]))index++;
    return index;
  }
  if(text.startsWith(literal,index))return index+literal.length;
  if(quotes[char]&&text[index]===quotes[char]||hyphen.test(char)&&hyphen.test(text[index]||''))return index+1;
  return -1;
}

export function inlineRows(lines,text,first=0){
  return matchRows(lines,lines.map(line=>displayProjection(line.text||'')),canonicalProjection(text),first);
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
      const next = characterEnd(visible,col,text,index);
      if (next >= 0) index = next;
      else if (!(hyphen.test(visible[col]) && col === visible.length-1 && n+1 < lines.length
        && /\p{L}/u.test(text[index] || ' '))) return null;
      offsets.push(index);
    }
    const columns=fromRaw?fromRaw.map(offset=>offsets[offset]):offsets;
    rows.push({line,start:toRaw?.[start]??start,end:toRaw?.[index]??index,
      offsets:toRaw?columns.map(offset=>toRaw[offset]):columns});
    let next = index;
    while (whitespace(text[next])) next++;
    if (next === text.length) return rows;
    if (next === index && !hyphen.test(line.text.at(-1))) return null;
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

export const hasRtlScript=text=>/[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(text);
const mixedLine=line=>!isRTLLine(line)&&hasRtlScript(line.text||'');
const glyphBag=text=>Array.from(normalizedDisplay(text).normalize('NFD').replace(/\s+/gu,'')).sort().join('');
const hebrewLetter = /^(?=\p{Letter}$)\p{Script=Hebrew}$/u;
const hebrewMark = /^(?=\p{Mark}$)\p{Script_Extensions=Hebrew}$/u;
const graphemeJoiner = '\u034f';
const hasHebrewMarks = text => Array.from(text.normalize('NFD')).some(character => hebrewMark.test(character));
const hebrewGlyphBag = text => Array.from(glyphBag(text)).filter(character => !hebrewMark.test(character)).join('');

export function findBidiCandidates(view, groups) {
  const byPage = directionalCandidates(view, groups);
  if (!groups.some(({ primary, paragraphs }) =>
    (paragraphs.length ? paragraphs : [primary]).some(flow => hasHebrewMarks(flow.text)))) return byPage;
  // Use one shortlist for marked Hebrew so an ambiguous extracted row
  // cannot become eligible through the ordinary path.
  for (const [page, candidates] of directionalCandidates(view, groups, true)) {
    byPage.set(page, (byPage.get(page) ?? []).concat(candidates));
  }
  return byPage;
}

function directionalCandidates(view, groups, markedHebrew = false) {
  const keyFor = markedHebrew ? hebrewGlyphBag : glyphBag;
  const lineByBag=new Map(),seenLines=new Set();
  for(const page of view.pages||[]){
    if(page.inlineReason||page.selectionReason&&!view.lazy)continue;
    for(const line of page.lines){
      if(line.ambiguousMarks||line.text.length+(line.bidiMarks?.length??0)>320||!hasRtlScript(line.text))continue;
      const text = line.text + (line.bidiMarks ?? '');
      if (markedHebrew && !Array.from(text).some(character => hebrewLetter.test(character))) continue;
      // PDF.js can insert joiners or omit separately positioned marks.
      // Only the shortlist uses base letters. Native glyph proof keeps
      // every authored mark and verifies its letter and position.
      const key = keyFor(markedHebrew ? text.replaceAll(graphemeJoiner, '') : text);
      if(seenLines.has(key))lineByBag.delete(key);
      else if(markedHebrew || mixedLine(line))lineByBag.set(key,line);
      seenLines.add(key);
    }
  }
  const sourcesByBag=new Map(),seenSources=new Set();
  for(const [order,{file,primary,paragraphs}] of groups.entries()){
    if(primary.fragment)continue;
    for(const flow of paragraphs.length?paragraphs:[primary]){
      if(flow.text.length>320||!hasRtlScript(flow.text)||/[\r\n\t]/u.test(flow.text))continue;
      const key=keyFor(flow.text);
      if(!lineByBag.has(key))continue;
      if(seenSources.has(key)){sourcesByBag.delete(key);continue}
      seenSources.add(key);
      if(flow.list_item||flow.numbered_heading!==undefined||flow.partial_start||flow.literal_text!==undefined)continue;
      if (markedHebrew !== hasHebrewMarks(flow.text)) continue;
      sourcesByBag.set(key,{file,flow,order});
    }
  }
  const byPage=new Map();
  for(const [key,source] of sourcesByBag){
    const line=lineByBag.get(key);
    if(!byPage.has(line.page))byPage.set(line.page,[]);
    byPage.get(line.page).push({...source,line});
  }
  return byPage;
}

function glyphCenterOnLine({ x, y, width, height }, line, margin = 1) {
  const centerX = x + width / 2, centerY = y + height / 2;
  return centerX >= line.x - margin && centerX <= line.x + line.width + margin &&
    centerY >= line.y - 1 && centerY <= line.y + line.height + 1;
}

function sameGlyphBox(a, b) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function shapedHebrewGlyphs(line, text, glyphs, pageLines) {
  if (!pageLines?.includes(line) || !hasHebrewMarks(text) || text.includes(graphemeJoiner) ||
      !line.text.includes(graphemeJoiner)) return null;

  // A shaped PDF.js text item can understate its advance. Extend by at
  // most one line height and refuse glyphs another visible row can own.
  const row = glyphs.filter(glyph => glyphCenterOnLine(glyph, line, line.height));
  if (!row.length || row.length > 320 ||
      !row.some(glyph => hebrewLetter.test(glyph.text[0]) && glyphCenterOnLine(glyph, line)) ||
      row.some(glyph => pageLines.some(other => other !== line && glyphCenterOnLine(glyph, other)))) return null;

  const joiners = row.filter(glyph => glyph.text === graphemeJoiner);
  if (joiners.length > line.text.split(graphemeJoiner).length - 1) return null;
  const visible = row.filter(glyph => glyph.text !== graphemeJoiner);
  for (const joiner of joiners) {
    const coincident = visible.filter(glyph => sameGlyphBox(glyph, joiner));
    if (joiners.some(other => other !== joiner && sameGlyphBox(other, joiner)) ||
        coincident.filter(glyph => hebrewLetter.test(glyph.text[0])).length !== 1 ||
        !coincident.some(glyph => glyph.text && Array.from(glyph.text).every(mark => hebrewMark.test(mark)))) return null;
  }
  return visible;
}

// Only unwrap commands already projected by the native flow parser. A
// wrapper edge must coincide with a complete displayed grapheme. Retain
// the original source for all edits and for the native formatting proof.
function bidiFormatting(flow){
  if(flow.generated_anchors?.length)return null;
  const project=content=>buildPlainProjection({text:flow.text,content,start:0})?.[0];
  if(project(flow.expected))return [];
  const stack=[],ranges=[];
  let plain='';
  for(const token of flow.expected.match(/\\[a-zA-Z]+\{\}|\\(?:textbf|textit|underline|textarabic|texthebrew)\{|\\[{}]|[{}]|[^\\{}]+|\\/gu)??[]){
    if(token.endsWith('{')&&token.length>2){
      stack.push({start:plain.length,underline:token==='\\underline{'});
    }else if(token==='}'){
      const open=stack.pop();
      if(!open||open.start===plain.length)return null;
      ranges.push({...open,end:plain.length});
    }else if(token==='{')return null;
    else plain+=token;
  }
  if(stack.length||!ranges.length)return null;
  const projection=project(plain);
  if(!projection)return null;
  const boundaries=graphemeBoundaries(flow.text),underlines=[];
  for(const range of ranges){
    const start=projection.offsets.indexOf(range.start),end=projection.offsets.indexOf(range.end);
    if(start<0||end<=start||boundaries&&(!boundaries.has(start)||!boundaries.has(end)))return null;
    if(range.underline)underlines.push({start,end});
  }
  return underlines;
}

function bidiFontSpans(text,line,clusters,underlines,recovered){
  const {runs}=line;
  const center=({left,right})=>(left+right)/2;
  const recoveredEnds=new Map();
  if(recovered){
    for(const run of runs){
      if(!run.text.includes(graphemeJoiner))continue;
      const end=Math.min(run.x+run.width+line.height,...runs
        .filter(other=>other.x>run.x).map(other=>other.x));
      const visible=clusters.filter(glyph=>run.x<=center(glyph)&&center(glyph)<end);
      // A shaped item can underreport its advance. Extend only up to the
      // next item and only when the full independently bound run agrees.
      if(glyphBag(visible.map(glyph=>glyph.text).join(''))===
          glyphBag(run.text.replaceAll(graphemeJoiner,'')))recoveredEnds.set(run,end);
    }
  }
  const spans=[];
  let font=null;
  const logical=new Map(clusters.map(cluster=>[cluster.start,cluster]));
  for(const {segment,index} of graphemeSegmenter.segment(text)){
    const glyph=logical.get(index);
    if(glyph){
      const x=center(glyph);
      const fonts=new Set(runs.filter(run=>run.x<=x&&
        (x<=run.x+run.width||x<(recoveredEnds.get(run)??run.x))).map(run=>run.font));
      if(fonts.size!==1)return null;
      font=fonts.values().next().value;
    }else if(!/^\s+$/u.test(segment))return null;
    const family=JSON.stringify(font??runs[0].font)+', Arial, serif';
    const underline=underlines.some(({start,end})=>start<=index&&index<end);
    const last=spans.at(-1),end=index+segment.length;
    if(last?.family===family&&last.underline===underline)last.end=end;
    else spans.push({family,underline,end});
  }
  return spans;
}

function editableBidiLayout(document,flow,line,layout,useNativeAdvance=false){
  const first=line.runs?.[0];
  const underlines=bidiFormatting(flow);
  if(!underlines||!first?.font||!Number.isFinite(line.baseline)||
      line.runs.some(run=>!run.font||!Number.isFinite(run.size)||!Number.isFinite(run.baseline)||
        Math.abs(run.size-first.size)>0.05||Math.abs(run.baseline-line.baseline)>0.5))return null;
  // Some rows have the same glyph order in either base direction. Preserve
  // that proven order and use the first strong letter for local draft alignment.
  const {clusters}=layout;
  const initial=flow.text.match(/\p{Letter}/u)?.[0];
  const base=layout.base??(initial&&hasRtlScript(initial)?'rtl':'ltr');
  const font=first.size+'px '+JSON.stringify(first.font)+', Arial, serif';
  let spans=null;
  if(underlines.length||line.runs.some(run=>run.font!==first.font)){
    spans=bidiFontSpans(flow.text,line,clusters,underlines,useNativeAdvance);
    if(!spans?.length)return null;
  }
  if(layout.isolatedNumbers){
    spans=bidiNumberSpans(flow.text,spans??undefined);
    if(!spans)return null;
  }
  const [original]=measureBidiOrders(document,flow.text,{font,bases:[base],spans});
  if(original?.length!==clusters.length)return null;
  const advance=original.at(-1).right;
  const center = glyph => (glyph.left + glyph.right) / 2;
  const measuredStart = center(original[0]), nativeStart = center(clusters[0]);
  const ratio = useNativeAdvance
    ? (center(clusters.at(-1)) - nativeStart) / (center(original.at(-1)) - measuredStart)
    : line.width / advance;
  if(!Number.isFinite(ratio)||ratio<0.8||ratio>1.25)return null;
  const left = useNativeAdvance ? nativeStart - measuredStart * ratio : line.x;
  const right = useNativeAdvance ? left + advance * ratio : line.x + line.width;
  if(original.some((glyph,i)=>glyph.start!==clusters[i].start||glyph.direction!==clusters[i].direction||
      Math.abs((glyph.left+glyph.right)*ratio/2+left-(clusters[i].left+clusters[i].right)/2)>1.5))return null;
  return {base,font,ratio,left,right,spans};
}

export function bindBidiPage(index,sources,document,candidates,glyphs,pageLines){
  const mapped=[];
  for(const {file,flow,order,line} of candidates){
    const [start,end]=flow.range;
    if(index.byLine.has(line)||index.entries.some(entry=>entry.file===file&&entry.start<end&&start<entry.end))continue;
    const orders = measureBidiOrders(document,flow.text);
    const isolatedSpans = bidiNumberSpans(flow.text);
    if(isolatedSpans){
      for(const alternate of measureBidiOrders(document,flow.text,{bases:['rtl'],spans:isolatedSpans})){
        alternate.isolatedNumbers=true;
        orders.push(alternate);
      }
    }
    const glyphsOnLine = glyphs.filter(glyph => glyphCenterOnLine(glyph, line));
    let layout = bindBidiGlyphLayout(orders, glyphsOnLine);
    let recovered = false;
    if (!layout) {
      const rowGlyphs = shapedHebrewGlyphs(line, flow.text, glyphs, pageLines);
      if (rowGlyphs) {
        layout = bindBidiGlyphLayout(orders, rowGlyphs);
        recovered = !!layout;
      }
    }
    if(!layout)continue;
    const bidiLayout=editableBidiLayout(document,flow,line,layout,recovered);
    const row={line,start:0,end:flow.text.length,clusters:layout.clusters,base:bidiLayout?.base??layout.base};
    if (recovered) {
      const left = Math.min(line.x, layout.clusters[0].left);
      const right = Math.max(line.x + line.width, layout.clusters.at(-1).right);
      row.nativeBounds = { ...line, x: left, width: right - left };
    }
    const entry={file,kind:'source',start,end,content:flow.expected,expected_source:sources[file],
      text:flow.text,rows:[row],page:line.page,readOnly:!bidiLayout,bidiLayout,order};
    const item={entry,row};
    index.byLine.set(line,item);
    if(!index.bySource.has(file))index.bySource.set(file,new Map());
    index.bySource.get(file).set(start,entry);
    const at=index.entries.findIndex(existing=>existing.order>order||existing.order===order&&existing.start>start);
    if(at<0)index.entries.push(entry);
    else index.entries.splice(at,0,entry);
    mapped.push(line);
  }
  return mapped;
}

export function buildInlineIndex(view, groups, sources, measure=null) {
  const byLine = new Map(), bySource = new Map(), entries=[];
  const fragments=groups.filter(group=>group.primary.fragment);
  if(fragments.length)groups=groups.filter(group=>!group.primary.fragment);
  const lines = (view.pages || []).flatMap(page=>
    ('inlineReason' in page?page.inlineReason:page.selectionReason)?[]:page.lines);
  const rendered=lines.map(line=>displayProjection(line.text||''));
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
          continuationStarts.get(wordKey(normalizedDisplay(token[0])))?.push({index,offset:token.index});
      }
    }
    const labelled=withoutLeadingLabel(lines[index],measure);
    if(labelled){
      const body=displayProjection(labelled.line.text),key=initialKey(body.text);
      if(!labelledByInitial.has(key))labelledByInitial.set(key,[]);
      labelledByInitial.get(key).push({n:index,...labelled,rendered:body});
    }
  }
  const matchText=(flow,text,literalPunctuation)=>{
    const source=canonicalProjection(text),result=[];
    const initial=initialKey(source.text);
    const add=(n,title=null)=>{
      const rows=matchRows(lines,rendered,source,n,title);
      if(!rows)return;
      const firstPage=rows[0].line.page,lastPage=rows.at(-1).line.page;
      const multiPage=firstPage!==lastPage;
      // Only a uniquely matched ordinary paragraph may continue onto a
      // consecutive page. A rendered heading, label, or unmapped line between
      // the pieces still prevents matchRows from consuming the passage.
      if(multiPage&&(title||flow.numbered_heading!==undefined||flow.list_item||flow.partial_start||text.includes('\n')||
          rows.some(({line},i)=>i&&line.page-rows[i-1].line.page>1)))return;
      // A visual run order alone cannot locate the logical caret in mixed text.
      if(rows.some(({line})=>!isRTLLine(line)&&line.runs?.some(run=>
        run.direction==='rtl'||/[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(run.text))))return;
      if(title?.offset){
        const clipped=clipLineStart(lines[n],title.offset,measure);
        if(!clipped)return;
        rows[0].line=clipped;
      }
      if(flow.list_item&&title?.joined)alignWrappedListLabel(rows);
      result.push({n,end:n+rows.length,rows,text,literalPunctuation,multiPage});
    };
    if(!flow.list_item)for(const n of byInitial.get(initial)||[])add(n);
    if(flow.partial_start){
      const word=initialWord(text);
      for(const {index,offset} of word&&continuationStarts.get(wordKey(word))||[]){
        const line=lines[index],text=line.text.slice(offset);
        add(index,{line:{...line,text},rendered:displayProjection(text),offset});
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
  const candidates=groups.flatMap(({file,primary,paragraphs},order)=>{
    const options=match(primary);
    if(options.length)return [{file,flow:primary,options,order}];
    return paragraphs.map(flow=>({file,flow,primary,options:match(flow),order}));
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
  for (const [i,{file,flow,primary,order}] of candidates.entries()) {
    if (!earliest[i] || earliest[i]!==latest[i]) continue;
    const {rows,text,literalPunctuation,multiPage}=earliest[i];
    const generatedAnchors=flow.generated_anchors?.map(([from,to,literal,position])=>
      literalPunctuation?[literal,literal+to-from,position]:[from,to,position]);
    const entry={file,kind:'source',start:flow.range[0],end:flow.range[1],content:flow.expected,
      ...(generatedAnchors?{generatedAnchors}:{}),
      expected_source:sources[file],text,rows,page:rows[0].line.page,literalPunctuation,order,
      ...(matches[i].length>1 ? {repeatedText:true} : {}),
      ...(multiPage ? {multiPage:true} : {}),
      ...(flow.heading_after===undefined ? {} : {headingAfter:flow.heading_after}),
      ...(flow.list_item ? {listItem:true} : {}),
      ...(flow.ordinary_bullet ? {ordinaryBullet:true} : {}),
      ...(flow.numbered_tail ? {numberedTail:true} : {})};
    // A page break can split a source flow, but adjacent paragraphs on either
    // page still share an editable passage when both mappings are unique.
    const previous=entries.at(-1);
    if(primary&&previous&&candidates[i-1]?.primary===primary&&earliest[i-1]?.end===earliest[i].n&&
        previous.file===file&&previous.page===entry.page&&!previous.multiPage&&!entry.multiPage&&
        (previous.literalPunctuation===undefined||literalPunctuation===undefined||
          previous.literalPunctuation===literalPunctuation)){
      if(!slices.has(file))slices.set(file,sourceReader(sources[file]));
      const source=slices.get(file),gap=source(previous.end,entry.start);
      if(/^[\t \r\n]*$/u.test(gap)&&gap.split('\n').length>=3){
        const shift=previous.text.length+1;
        if(generatedAnchors){
          (previous.generatedAnchors??=[]).push(...generatedAnchors.map(([from,to,position])=>
            [from+shift,to+shift,position]));
        }
        previous.text+='\n'+entry.text;
        previous.end=entry.end;
        previous.literalPunctuation??=literalPunctuation;
        if(entry.repeatedText)previous.repeatedText=true;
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
    if(entry.multiPage){
      entry.rowsByPage=new Map();
      for(const row of rows){
        const number=row.line.page;
        if(!entry.rowsByPage.has(number))entry.rowsByPage.set(number,[]);
        entry.rowsByPage.get(number).push(row);
      }
    }
    if(!bySource.has(file))bySource.set(file,new Map());
    bySource.get(file).set(entry.start,entry);
    for(const row of rows) {
      row.stops=measuredCaretStops(row.line,measure);
      byLine.set(row.line.originalLine||row.line,{entry,row});
    }
  }
  const index={byLine,bySource,entries,segments:new Map(),sourceSlices:slices};
  if(fragments.length)bindFragments(index,fragments,lines,rendered,sources,measure);
  return index;
}

export function findInlineFlow(view,policy) {
  const entry=view.inlineIndex?.bySource.get(policy.file)?.get(policy.start);
  if(entry && !entry.readOnly && !entry.multiPage && entry.text===policy.text)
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

export function adjacentBulletJoin(index, entry, forward=false) {
  const position = index?.entries.indexOf(entry) ?? -1;
  if (position < 0) return null;
  const first = forward ? entry : index.entries[position - 1];
  const second = forward ? index.entries[position + 1] : entry;
  if (!first?.ordinaryBullet || !second?.ordinaryBullet || first.file !== second.file || first.page !== second.page
      || first.expected_source !== second.expected_source
      || first.content !== first.text || second.content !== second.text)
    return null;
  const read = sourceReader(entry.expected_source);
  if (!/^[ \t\r\n]+\\item[ \t\r\n]+$/u.test(read(first.end, second.start))) return null;
  return {first, second, selection:{...first, end:second.end, content:read(first.start,second.end)}};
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
  if(line.segment)return measuredCaretStops(line.originalLine,measure).slice(line.segment[0],line.segment[1]+1);
  if(line.prefixLength)return measuredCaretStops(line.originalLine,measure).slice(line.prefixLength);
  // Use the individual PDF font and width of each run, including mixed style.
  const stops=[],rtl=isRTLLine(line);
  for(const run of line.runs || [line]) {
    const text=run.text??line.text,x=run.x??line.x,width=run.width??line.width;
    stops.push(rtl?x+width:x);
    if(measure) measure.font=run.size+'px '+(run.font?JSON.stringify(run.font)+', serif':'serif');
    if(rtl&&measure?.canvas?.ownerDocument){
      const display=displayProjection(text);
      const shaped=rtlAdvances(measure.canvas.ownerDocument,display.text,measure.font);
      if(shaped){
        for(let i=1;i<=text.length;i++)stops.push(x+width*(1-shaped[display.fromRaw?.[i]??i]));
        continue;
      }
    }
    const advance=s=>measure?.measureText(s).width??s.length,total=advance(text)||1;
    for(let i=1;i<=text.length;i++){
      const fraction=advance(text.slice(0,i))/total;
      stops.push(x+width*(rtl?1-fraction:fraction));
    }
  }
  return stops;
}

export function caretOffset(stops,x,allowed=null) {
  if(!Number.isFinite(x)||!stops.length)return null;
  const descending=stops[0]>stops.at(-1);
  let right=stops.findIndex(stop=>descending?stop<x:stop>x);
  if(right<0)right=stops.length;
  let left=right-1;
  if(allowed){
    while(left>=0&&!allowed(left))left--;
    while(right<stops.length&&!allowed(right))right++;
  }
  if(left<0)return right<stops.length?right:null;
  if(right===stops.length)return left;
  return Math.abs(x-stops[left])<=Math.abs(stops[right]-x)?left:right;
}

/** Return the logical start of the glyph interval hit by a pointer. */
export function caretInterval(stops,offsets,x,allowed=null){
  if(!Number.isFinite(x))return null;
  let previous=-1;
  for(const [index,stop] of stops.entries()){
    if(allowed&&!allowed(index))continue;
    if(previous>=0&&offsets[previous]!==offsets[index]&&
      x>=Math.min(stops[previous],stop)&&x<Math.max(stops[previous],stop))return offsets[previous];
    previous=index;
  }
  return null;
}

export function isRTLLine(line) {
  const runs=line?.runs;
  if(!runs?.length||line.bidiMarks||line.ambiguousMarks)return false;
  // A row with only right-to-left runs has one logical direction even when
  // a font change splits it. Overlap leaves the run order ambiguous.
  const script=/[\p{Script=Hebrew}\p{Script=Arabic}]/u;
  const characters=/^[\p{Script_Extensions=Hebrew}\p{Script_Extensions=Arabic}\p{Mark}\p{Punctuation}\p{White_Space}]+$/u;
  return runs.every(({text,direction,x,width},i)=>direction==='rtl'&&typeof text==='string'&&!/^\p{Mark}/u.test(text)&&
    !/\p{N}/u.test(text)&&characters.test(text)&&(!i||x+width<=runs[i-1].x))&&
    runs.some(({text})=>script.test(text));
}
