import {canonicalProjection,characterEnd,displayProjection,hasRtlScript,initialKey,isRTLLine,measuredCaretStops} from './inline-text.js';

// Command arguments, table cells and link labels often share a PDF line with
// other text. Match each one to its own part of the typeset lines. The native
// proof checks the chosen position again before it changes the source.
const wordCharacter=/[\p{L}\p{N}\p{M}]/u;
const blank=character=>/\s/u.test(character||' ');
const lineHyphen=/[-\u2010\u2011]$/u;
const splitsWord=(before,after)=>!!before&&!!after&&wordCharacter.test(before)&&wordCharacter.test(after);

function clipLine(line,from,to,measure){
  if(from===0&&to===line.text.length)return line;
  const stops=measuredCaretStops(line,measure),runs=[];
  let start=0;
  for(const run of line.runs||[line]){
    const text=run.text,end=start+text.length,a=Math.max(from,start),b=Math.min(to,end);
    if(a<b)runs.push({...run,text:text.slice(a-start,b-start),x:stops[a],width:stops[b]-stops[a]});
    start=end+1; // groupTextRuns joins font runs with one synthetic space.
  }
  if(!runs.length||!(stops[to]>stops[from]))return null;
  return {...line,text:line.text.slice(from,to),x:stops[from],width:stops[to]-stops[from],runs,
    originalLine:line,segment:[from,to]};
}

/** Return each editable part of a PDF line in reading order. */
export function inlineLineItems(index,line){
  const original=line?.originalLine||line,items=index?.segments?.get(original);
  if(items)return items;
  const item=index?.byLine.get(original);
  return item?[item]:[];
}

/** Choose the editable part at a pointer or caret position. */
export function inlineLineItemAt(index,line,x){
  const original=line?.originalLine||line,items=index?.segments?.get(original);
  if(!items||!Number.isFinite(x))return index?.byLine.get(original);
  let nearest=null,distance=Infinity;
  for(const item of items){
    const {line:part}=item.row,gap=Math.max(part.x-x,x-part.x-part.width,0);
    if(gap<distance){nearest=item;distance=gap}
  }
  // The margins beside a line belong to its first or last part. A gap in the
  // middle can hold text that stays read-only.
  const outside=x<=original.x||x>=original.x+original.width;
  return nearest&&(outside||distance<=original.height*0.6)?nearest:undefined;
}

export function bindFragments(index,groups,lines,rendered,sources,measure){
  const {byLine,bySource,entries}=index;
  const pending=groups.map(({file,primary})=>({file,flow:primary})).filter(({file,flow})=>
    flow.text.trim()&&!hasRtlScript(flow.text)&&
    !entries.some(entry=>entry.file===file&&entry.start<flow.range[1]&&flow.range[0]<entry.end));
  if(!pending.length)return;
  const numbers=new Map(lines.map((line,n)=>[line,n]));
  const claimed=lines.map(()=>[]);
  const claim=(n,from,to)=>claimed[n].push([from,to]);
  for(const {rows} of entries)for(const {line} of rows){
    const original=line.originalLine||line,n=numbers.get(original);
    if(n!==undefined)claim(n,line.prefixLength?rendered[n].fromRaw?.[line.prefixLength]??line.prefixLength:0,Infinity);
  }
  const usable=lines.map((line,n)=>!isRTLLine(line)&&!line.bidiMarks&&!line.ambiguousMarks&&
    !hasRtlScript(line.text||'')&&!claimed[n].some(([from])=>from===0));
  const starts=new Map();
  for(const [n,{text}] of rendered.entries()){
    if(!usable[n])continue;
    for(let column=0;column<text.length;column++){
      if(blank(text[column])||splitsWord(text[column-1],text[column]))continue;
      const key=initialKey(text[column]);
      if(!starts.has(key))starts.set(key,[]);
      starts.get(key).push([n,column]);
    }
  }
  // A paragraph box continues on one of the next lines below it. Other
  // columns can appear between its lines in the page order.
  const following=n=>{
    const line=lines[n],next=[];
    for(let m=n+1;m<lines.length&&m<=n+12&&lines[m].page===line.page;m++){
      const other=lines[m];
      if(usable[m]&&other.y>line.y+line.height*0.5&&other.y<line.y+line.height*3&&
        other.x<line.x+line.width&&line.x<other.x+other.width)next.push(m);
    }
    return next;
  };
  const read=(text,n,from,at,depth)=>{
    const visible=rendered[n].text,offsets=[at];
    let column=from,offset=at;
    for(;column<visible.length;column++){
      const next=characterEnd(visible,column,text,offset);
      // TeX adds a hyphen when it breaks a word at the end of a line.
      if(next>=0)offset=next;
      else if(column!==visible.length-1||!lineHyphen.test(visible)||!wordCharacter.test(text[offset]||''))return null;
      offsets.push(offset);
      if(offset===text.length){column++;break}
    }
    while(offsets.length>1&&blank(visible[column-1])){column--;offsets.pop()}
    const part={n,from,to:column,offsets,start:at,end:offset};
    if(offset===text.length)return splitsWord(visible[column-1],visible[column])?null:[part];
    if(depth>40||column<visible.trimEnd().length)return null;
    let next=offset;
    while(blank(text[next])&&next<text.length)next++;
    if(next===offset&&!lineHyphen.test(visible))return null;
    for(const m of following(n)){
      const rest=read(text,m,0,next,depth+1);
      if(rest)return [part,...rest];
    }
    return null;
  };
  const byText=new Map();
  for(const item of pending){
    const source=canonicalProjection(item.flow.text),text=source.text.trim();
    if(text!==source.text)continue;
    if(!byText.has(text))byText.set(text,{text,items:[],places:null});
    Object.assign(item,{source,place:null});
    byText.get(text).items.push(item);
  }
  const texts=[...byText.values()].sort((a,b)=>b.text.length-a.text.length);
  for(const group of texts){
    group.places=[];
    for(const [n,column] of starts.get(initialKey(group.text))||[]){
      const parts=read(group.text,n,column,0,0);
      if(parts)group.places.push(parts);
    }
    group.copies=group.places.length;
  }
  const free=parts=>parts.every(({n,from,to})=>!claimed[n].some(([a,b])=>a<to&&from<b));
  const position=parts=>parts[0].n*1e5+parts[0].from;
  const place=(item,parts)=>{
    item.place=parts;
    for(const {n,from,to} of parts)claim(n,from,to);
  };
  // Neighbors in the same source file bound the position of a repeated text.
  const anchors=()=>[
    ...entries.map(({file,start,rows})=>({file,start,at:(numbers.get(rows[0].line.originalLine||rows[0].line)??-1)*1e5})),
    ...pending.filter(item=>item.place).map(({file,flow,place})=>({file,start:flow.range[0],at:position(place)})),
  ];
  for(let changed=true;changed;){
    changed=false;
    let known=null;
    for(const group of texts){
      const open=group.items.filter(item=>!item.place);
      if(!open.length)continue;
      const places=group.places.filter(free);
      if(!places.length)continue;
      if(places.length===open.length&&places.every((parts,i)=>!i||position(places[i-1])<position(parts))){
        open.forEach((item,i)=>place(item,places[i]));
        changed=true;
        continue;
      }
      known??=anchors();
      for(const item of open){
        let low=-1,high=Infinity,before=-1,after=Infinity;
        for(const {file,start,at} of known){
          if(file!==item.file)continue;
          if(start<item.flow.range[0]&&start>before){before=start;low=at}
          if(start>item.flow.range[0]&&start<after){after=start;high=at}
        }
        const between=places.filter(parts=>free(parts)&&position(parts)>low&&position(parts)<high);
        const rivals=open.filter(other=>other!==item&&!other.place&&other.file===item.file&&
          other.flow.range[0]>before&&other.flow.range[0]<after);
        if(between.length===1&&!rivals.length){place(item,between[0]);changed=true;break}
      }
      if(changed)break;
    }
  }
  const touched=new Set();
  for(const {file,flow,source,place:parts} of pending){
    if(!parts)continue;
    const rows=parts.map(({n,from,to,offsets,start,end})=>{
      const {fromRaw,toRaw}=rendered[n],raw=offset=>source.toRaw?.[offset]??offset;
      const rawFrom=toRaw?.[from]??from,rawTo=toRaw?.[to]??to;
      const line=clipLine(lines[n],rawFrom,rawTo,measure);
      const columns=[];
      for(let column=rawFrom;column<=rawTo;column++)
        columns.push(raw(offsets[Math.min(Math.max((fromRaw?.[column]??column)-from,0),offsets.length-1)]));
      return line&&{line,start:raw(start),end:raw(end),offsets:columns};
    });
    if(rows.some(row=>!row))continue;
    const [start,end]=flow.range,siblings=entries.filter(entry=>entry.file===file);
    const next=siblings.find(entry=>entry.start>start),previous=siblings.findLast(entry=>entry.start<start);
    const entry={file,kind:'source',fragment:true,start,end,content:flow.expected,expected_source:sources[file],
      text:flow.text,rows,page:rows[0].line.page,order:(previous??next)?.order??0,
      ...(byText.get(source.text).copies>1?{repeatedText:true}:{})};
    if(next)entries.splice(entries.indexOf(next),0,entry);
    else if(previous)entries.splice(entries.indexOf(previous)+1,0,entry);
    else entries.push(entry);
    if(!bySource.has(file))bySource.set(file,new Map());
    bySource.get(file).set(start,entry);
    for(const row of rows){
      row.stops=measuredCaretStops(row.line,measure);
      const original=row.line.originalLine||row.line;
      if(!index.segments.has(original)){
        const whole=byLine.get(original);
        index.segments.set(original,whole?[whole]:[]);
      }
      index.segments.get(original).push({entry,row});
      touched.add(original);
    }
  }
  for(const line of touched){
    const items=index.segments.get(line).sort((a,b)=>a.row.line.x-b.row.line.x);
    byLine.set(line,items[0]);
  }
}
