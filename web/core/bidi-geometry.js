const segmenter=new Intl.Segmenter(undefined,{granularity:'grapheme'});
const strongRTL=/^(?=\p{Letter}$)[\p{Script=Hebrew}\p{Script=Arabic}]$/u;
const strongLTR=/^(?=\p{Letter}$)\p{Script=Latin}$/u;
const digits=/^\p{Decimal_Number}$/u;
const whitespace=/^\s+$/u;
const close=(a,b)=>Math.abs(a-b)<0.2;

function visualOrder(range,text,base){
  const node=range.startContainer;
  const parent=node.parentElement;
  parent.dir=base;
  const origin=parent.getBoundingClientRect().left;
  const xAt=index=>{
    range.setStart(node,index);range.collapse(true);
    return range.getBoundingClientRect().left-origin;
  };
  const ordered=[];
  for(const {segment,index:start} of segmenter.segment(text)){
    if(whitespace.test(segment))continue;
    const end=start+segment.length;
    range.setStart(node,start);range.setEnd(node,end);
    const bounds=range.getBoundingClientRect(),left=bounds.left-origin,right=bounds.right-origin;
    if(right-left<0.2||range.getClientRects().length!==1)return null;
    const before=xAt(start),after=xAt(end);
    const leftToRight=close(before,left)||close(after,right);
    const rightToLeft=close(before,right)||close(after,left);
    const strong=strongRTL.test(segment)?'rtl':strongLTR.test(segment)||digits.test(segment)?'ltr':null;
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
export function measureBidiOrders(document,text,{font='20px Arial',bases=['ltr','rtl']}={}){
  if(!text||text.length>320||/[\r\n\t\p{Bidi_Control}]/u.test(text))return [];
  const parent=document.createElement('div');
  Object.assign(parent.style,{position:'fixed',top:'0',left:'0',visibility:'hidden',pointerEvents:'none',
    contain:'layout',whiteSpace:'pre',width:'max-content',font,unicodeBidi:'isolate'});
  const node=document.createTextNode(text),range=document.createRange();
  parent.append(node);document.body.append(parent);
  try{
    range.setStart(node,0);
    return bases.map(base=>{
      const order=visualOrder(range,text,base);
      return order&&Object.assign(order,{base});
    }).filter(Boolean);
  }finally{parent.remove()}
}

/** Require every non-space authored grapheme to account for one independently
    positioned glyph, in visual order. Refuse a second plausible source order. */
export function bindBidiGlyphLayout(orders,glyphs){
  if(!glyphs.length||glyphs.length>320)return null;
  const positioned=glyphs.map(({text,x,width})=>({text:text.normalize('NFC'),left:x,right:x+width}))
    .sort((a,b)=>(a.left+a.right)-(b.left+b.right));
  if(positioned.some(({left,right},i)=>!Number.isFinite(left)||!Number.isFinite(right)||left<0||left>=right||
    i>0&&left+right-positioned[i-1].left-positioned[i-1].right<0.1))return null;
  let identity=null,bound=null,base=null;
  for(const order of orders){
    if(order.length!==positioned.length||order.some(({text},i)=>text!==positioned[i].text))continue;
    const key=order.map(({start,end,direction})=>start+':'+end+':'+direction).join(',');
    if(identity!==null&&key!==identity)return null;
    base=identity===null?order.base??null:base===order.base?base:null;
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
  return {clusters:bound,base};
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

export function moveBidiCaret(clusters,point,step){
  const current=bidiCaretAtOffset(clusters,point.offset,point.affinity);
  if(!current)return null;
  const stops=bidiCaretStops(clusters),index=stops.findIndex(stop=>stop.offset===current.offset&&stop.affinity===current.affinity);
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
