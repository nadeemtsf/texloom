const segmenter=new Intl.Segmenter(undefined,{granularity:'grapheme'});
const words=new Intl.Segmenter(undefined,{granularity:'word'});
const strongRTL=/^(?=\p{Letter}$)[\p{Script=Hebrew}\p{Script=Arabic}]$/u;
const strongLTR=/^(?=\p{Letter}$)\p{Script=Latin}$/u;
const digits=/^\p{Decimal_Number}$/u;
const whitespace=/^\s+$/u;
const close=(a,b)=>Math.abs(a-b)<0.2;

// Compare shaped PDF letters without rewriting the authenticated source.
// A ligature representing several letters has no proven interior stop.
export function normalizedDisplay(text){
  return text.replace(/[\uFB1D-\uFDFF\uFE70-\uFEFC]/gu,character=>{
    const logical=character.normalize('NFKC');
    return strongRTL.test(logical[0])&&/^\p{Letter}\p{Mark}*$/u.test(logical)?logical:character;
  }).normalize('NFC');
}

// XeTeX can typeset numbers following Latin words as separate runs in an
// RTL paragraph. Isolate those runs in the browser without adding characters.
export function bidiNumberSpans(text,spans=[{end:text.length}]){
  const numbers=Array.from(text.matchAll(/\p{Script=Latin}\p{Mark}*[ \u00a0]+([0-9]+)/gu),match=>{
    const end=match.index+match[0].length;
    return {start:end-match[1].length,end};
  });
  if(!numbers.length||spans.some(({end})=>numbers.some(number=>number.start<end&&end<number.end)))return null;
  const result=[];
  let start=0,numberIndex=0;
  for(const span of spans){
    while(start<span.end){
      const number=numbers[numberIndex];
      if(number&&start>=number.end){numberIndex++;continue}
      const isolate=!!number&&start>=number.start;
      const end=Math.min(span.end,number?(isolate?number.end:number.start):span.end);
      result.push({...span,end,isolate});
      start=end;
    }
  }
  return result;
}

function visualOrder(parent,parts,range,text,base,includeSpaces){
  parent.dir=base;
  const origin=parent.getBoundingClientRect().left;
  let part=0;
  const xAt=(node,index)=>{
    range.setStart(node,index);range.collapse(true);
    return range.getBoundingClientRect().left-origin;
  };
  const ordered=[];
  for(const {segment,index:start} of segmenter.segment(text)){
    if(!includeSpaces&&whitespace.test(segment))continue;
    const end=start+segment.length;
    while(part<parts.length&&start>=parts[part].end)part++;
    if(!parts[part]||end>parts[part].end)return null;
    const {node,offset}=parts[part];
    range.setStart(node,start-offset);range.setEnd(node,end-offset);
    const bounds=range.getBoundingClientRect(),left=bounds.left-origin,right=bounds.right-origin;
    if(right-left<0.2||range.getClientRects().length!==1)return null;
    const before=xAt(node,start-offset),after=xAt(node,end-offset);
    const leftToRight=close(before,left)||close(after,right);
    const rightToLeft=close(before,right)||close(after,left);
    const initial=String.fromCodePoint(segment.codePointAt(0));
    const strong=strongRTL.test(initial)?'rtl':strongLTR.test(initial)||digits.test(initial)?'ltr':null;
    const direction=strong??(leftToRight!==rightToLeft?(leftToRight?'ltr':'rtl'):null);
    if(!direction)return null;
    ordered.push({text:segment.normalize('NFC'),start,end,direction,left,right});
  }
  ordered.sort((a,b)=>a.left-b.left);
  // Negative kerning can slightly overlap neighboring boxes. A tied start
  // still cannot assign distinct visual positions to both source clusters.
  return ordered.every((item,index)=>!index||item.left>ordered[index-1].left)?ordered:null;
}

/** Compute the source's visual order in an isolated, unwrapped browser line.
    The browser's widths and positions are used only for order and direction.
    Actual caret and selection geometry must come from the compiled PDF. */
export function measureBidiOrders(document,text,{font='20px Arial',bases=['ltr','rtl'],includeSpaces=false,spans=null}={}){
  if(!text||text.length>320||/[\r\n\t\p{Bidi_Control}]/u.test(text))return [];
  const parent=document.createElement('div');
  Object.assign(parent.style,{position:'fixed',top:'0',left:'0',visibility:'hidden',pointerEvents:'none',
    contain:'layout',whiteSpace:'pre',width:'max-content',font,unicodeBidi:'isolate'});
  const range=document.createRange(),parts=[];
  let offset=0;
  for(const {end,family,isolate} of spans??[{end:text.length}]){
    const node=document.createTextNode(text.slice(offset,end));
    if(family||isolate){
      const span=document.createElement('span');
      if(family)span.style.fontFamily=family;
      if(isolate){span.dir='ltr';span.style.unicodeBidi='isolate'}
      span.append(node);
      parent.append(span);
    }else parent.append(node);
    parts.push({node,offset,end});
    offset=end;
  }
  document.body.append(parent);
  try{
    return bases.map(base=>{
      const order=visualOrder(parent,parts,range,text,base,includeSpaces);
      return order&&Object.assign(order,{base});
    }).filter(Boolean);
  }finally{parent.remove()}
}

// Shaping each prefix in isolation turns a medial Arabic letter into a
// final form. Measure the complete run once, then fit its grapheme edges
// to the width of this one PDF run (or its scaled canvas replacement).
export function rtlAdvances(document,text,font){
  if(!document?.body||!document.createRange||!/[\p{Script=Arabic}\p{Mark}]/u.test(text))return null;
  const [order]=measureBidiOrders(document,text,{font,bases:['rtl'],includeSpaces:true});
  if(!order?.length)return null;
  const left=order[0].left,right=order.at(-1).right,width=right-left;
  if(!(width>0))return null;
  const advances=new Array(text.length+1);
  let cursor=0,previous=0;
  for(let i=order.length-1;i>=0;i--){
    const glyph=order[i];
    if(glyph.direction!=='rtl'||glyph.start!==cursor)return null;
    const edge=i===0?left:(glyph.left+order[i-1].right)/2;
    const fraction=(right-edge)/width;
    if(!(fraction>previous&&fraction<=1))return null;
    advances.fill(previous,cursor,glyph.end);
    cursor=glyph.end;
    previous=fraction;
  }
  if(cursor!==text.length)return null;
  advances[cursor]=1;
  return advances;
}

function positionedClusters(glyphs){
  const bases=[],marks=[];
  for(const {text,x,width} of glyphs){
    if(!Number.isFinite(x)||!Number.isFinite(x+width)||x<0||width<0)return null;
    const glyph={text:normalizedDisplay(text),left:x,right:x+width};
    if(/^\p{Mark}+$/u.test(glyph.text))marks.push(glyph);
    else if(width>0)bases.push(glyph);
    else return null;
  }
  // PDFium can return niqqud or vowel signs in separate ink boxes. Only
  // attach a mark if its centre belongs to exactly one base. Keep the base
  // advance and require all marks to match the same authored cluster below.
  for(const mark of marks){
    const center=(mark.left+mark.right)/2;
    const owners=bases.filter(glyph=>glyph.left<=center&&center<=glyph.right);
    if(owners.length!==1||!strongRTL.test(owners[0].text[0]))return null;
    owners[0].text=(owners[0].text+mark.text).normalize('NFC');
  }
  bases.sort((a,b)=>(a.left+a.right)-(b.left+b.right));
  if(bases.some(({left,right},i)=>i>0&&left+right-bases[i-1].left-bases[i-1].right<0.1))return null;
  return bases;
}

/** Require an independently positioned cluster for each non-space authored
    grapheme in visual order. Refuse a second plausible source order. */
export function bindBidiGlyphLayout(orders,glyphs){
  if(!glyphs.length||glyphs.length>320)return null;
  const positioned=positionedClusters(glyphs);
  if(!positioned?.length)return null;
  let identity=null,bound=null,base=null,isolatedNumbers=false;
  for(const order of orders){
    if(order.length!==positioned.length||order.some(({text},i)=>text!==positioned[i].text))continue;
    const key=order.map(({start,end,direction})=>start+':'+end+':'+direction).join(',');
    if(identity!==null&&key!==identity)return null;
    const alternate=!!order.isolatedNumbers;
    // An equivalent fallback does not change a working browser order.
    if(identity!==null&&!isolatedNumbers&&alternate)continue;
    base=identity===null||isolatedNumbers!==alternate?order.base??null:base===order.base?base:null;
    isolatedNumbers=alternate;
    identity=key;
    bound=order.map(({start,end,direction},i)=>({...positioned[i],start,end,direction}));
  }
  if(!bound)return null;
  // Ink can overhang the next character slightly. Preserve its visual order
  // and split the shared gap/overhang at the midpoint between the two edges.
  for(let i=1;i<bound.length;i++){
    const before=bound[i-1],after=bound[i];
    if(before.right>=after.left){
      const mid=(before.right+after.left)/2;
      if(mid<=before.left||mid>=after.right)return null;
      before.right=after.left=mid;
    }
  }
  return isolatedNumbers?{clusters:bound,base,isolatedNumbers}:{clusters:bound,base};
}

export function bindBidiGlyphs(orders,glyphs){
  return bindBidiGlyphLayout(orders,glyphs)?.clusters??null;
}

export function bidiCaretStops(clusters){
  const stops=[];
  for(const {start,end,direction,left,right} of clusters){
    const rtl=direction==='rtl';
    stops.push({offset:rtl?end:start,affinity:rtl?'trailing':'leading',x:left},
      {offset:rtl?start:end,affinity:rtl?'leading':'trailing',x:right});
  }
  return stops;
}

export function bidiCaretAtOffset(clusters,offset,affinity){
  const stops=bidiCaretStops(clusters).filter(stop=>stop.offset===offset);
  return stops.find(stop=>stop.affinity===affinity)??stops[0]??null;
}

export function bidiRangeEdge(clusters,anchor,head,step){
  const start=Math.min(anchor,head),end=Math.max(anchor,head);
  const selected=cluster=>start<=cluster.start&&cluster.end<=end;
  // The outside edge can belong to an interior logical cluster when the
  // selection spans differently directed runs.
  const cluster=step<0?clusters.find(selected):clusters.findLast(selected);
  if(!cluster)return null;
  const [left,right]=bidiCaretStops([cluster]);
  return step<0?left:right;
}

export function moveBidiCaret(clusters,point,step,wordText=null){
  if(step!==-1&&step!==1)return null;
  const current=bidiCaretAtOffset(clusters,point.offset,point.affinity);
  if(!current)return null;
  const stops=bidiCaretStops(clusters),index=stops.findIndex(stop=>stop.offset===current.offset&&stop.affinity===current.affinity);
  if(wordText!==null){
    // Walk the intervals crossed on screen. A visual step left may advance
    // the logical offset inside Hebrew, then decrease it in a numeric run.
    const segments=words.segment(wordText);
    let word=null,edge=null;
    const first=step>0?Math.ceil(index/2):Math.floor((index-1)/2);
    for(let i=first;i>=0&&i<clusters.length;i+=step){
      const cluster=clusters[i],part=segments.containing(cluster.start);
      if(word&&(part?.index!==word.index||cluster.direction!==word.direction))break;
      if(part?.isWordLike)word={index:part.index,direction:cluster.direction};
      edge=stops[2*i+(step>0?1:0)];
    }
    return edge;
  }
  for(let i=index+step;i>=0&&i<stops.length;i+=step){
    if(stops[i].offset!==current.offset)return stops[i];
  }
  return null;
}

export function bidiCaretAtX(clusters,x){
  if(!Number.isFinite(x))return null;
  return bidiCaretStops(clusters).reduce((nearest,stop)=>
    nearest&&Math.abs(x-nearest.x)<=Math.abs(x-stop.x)?nearest:stop,null);
}

export function bidiSelectionSegments(clusters,from,to){
  const spans=[];
  let active=null;
  for(const {start,end,left,right} of clusters){
    if(from<=start&&end<=to){
      if(active)active.right=right;
      else {active={left,right};spans.push(active)}
    }else active=null;
  }
  return spans;
}
