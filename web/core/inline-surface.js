import {bidiCaretAtOffset,bidiCaretAtX,bidiSelectionSegments} from './bidi-geometry.js';
import {paintInlineDraft} from './inline-draft.js';
import {reprojectRangePointInEntry} from './inline-range.js';
import {caretInterval,caretOffset,graphemeBoundaries,isRTLLine,wordRangeAt} from './inline-text.js';

// Refresh already reads the browser's text. Check that this simple DOM
// structure accounts for all of that text before caching any offsets.
function simpleTextOffsets(element,value) {
  const offsets=new WeakMap();
  let offset=0;
  const add=text=>{
    if(text.nodeType!==Node.TEXT_NODE||!value.startsWith(text.data,offset))return false;
    offsets.set(text,offset);
    offset+=text.length;
    return true;
  };
  for(const [index,block] of Array.from(element.childNodes).entries()){
    if(block.nodeName!=='DIV'||(index&&value[offset++]!=='\n'))return null;
    if(block.childNodes.length===1&&block.firstChild.nodeName==='BR')offsets.set(block,offset);
    for(const child of block.childNodes){
      if(child.nodeName==='BR'&&block.childNodes.length===1)continue;
      if(child.nodeName==='SPAN'){
        if(!Array.from(child.childNodes).every(add))return null;
      }else if(!add(child))return null;
    }
  }
  return offset===value.length?offsets:null;
}

export function inlineSelectionMark(document,row,from,to,scale,caret=false,affinity=null) {
  if(row.clusters){
    const fragment=document.createDocumentFragment();
    const position=caret&&bidiCaretAtOffset(row.clusters,from,affinity);
    const spans=caret?(position?[{left:position.x,right:position.x}]:[]):bidiSelectionSegments(row.clusters,from,to);
    for(const {left,right} of spans)fragment.append(selectionMarker(document,row,left,right,scale,caret));
    return fragment;
  }
  const x=offset=>{
    const column=row.offsets.findIndex(boundary=>boundary>=offset);
    return column<0?row.stops.at(-1):row.stops[column];
  };
  return selectionMarker(document,row,x(from),x(to),scale,caret);
}
function selectionMarker(document,row,fromX,toX,scale,caret){
  const marker=document.createElement('span'),left=Math.min(fromX,toX);
  marker.className=caret?'pdf-typing-caret':'pdf-typing-range';
  Object.assign(marker.style,{left:left*scale+'px',top:row.line.y*scale+'px',
    height:row.line.height*scale+'px',width:caret?'1px':Math.max(1,Math.abs(toX-fromX)*scale)+'px'});
    return marker;
}

// Chromium may count a placeholder BR as another newline when a whole
// editable block is cleared. Only project the block boundaries we authored.
function paragraphDraftText(element){
  const paragraphs=[];
  for(const block of element.childNodes){
    if(block.nodeName!=='DIV')return null;
    for(const child of block.childNodes){
      if(child.nodeName==='#text'||child.nodeName==='BR'&&block.childNodes.length===1)continue;
      if(child.nodeName!=='SPAN'||!Array.from(child.childNodes).every(node=>node.nodeName==='#text'))return null;
    }
    paragraphs.push(block.textContent);
  }
  return paragraphs.join('\n');
}

// innerText is empty while Home or another project hides the document. Read
// a rendered copy then, or leaving the page would look like deleting the text.
function visibleText(element) {
  if(element.checkVisibility?.({visibilityProperty:true})!==false)return element.innerText;
  const copy=element.cloneNode(true),{body}=element.ownerDocument;
  copy.removeAttribute('id');copy.removeAttribute('contenteditable');copy.hidden=false;
  copy.style.cssText='position:fixed;left:-100000px;display:block;white-space:pre-wrap;visibility:visible;opacity:0';
  body.append(copy);
  try{return copy.innerText}finally{copy.remove()}
}

// The browser owns the caret, IME, selection and keyboard editing. Keep each
// logical break as an actual newline so Backspace can traverse styled spans.
export class InlineSurface {
  constructor(element) {
    this.element=element;
    this.unmapped = false;
    this.markers=element.ownerDocument.createElement('div');
    this.markers.className='pdf-typing-selection';
    this.markers.setAttribute('aria-hidden','true');
    this.draft=element.ownerDocument.createElement('canvas');
    this.draft.className='pdf-typing-line-draft';
    this.draft.setAttribute('aria-hidden','true');
    this.draft.hidden=true;
    this.invalidateTextOffsets=()=>{
      this.textOffsets=null;
      this.affinity=null;
      this.affinityOffset=null;
    };
    element.addEventListener('input',this.invalidateTextOffsets,true);
    element.addEventListener('compositionstart',this.invalidateTextOffsets,true);
  }
  get value() {
    return (this.paragraphDeletion?paragraphDraftText(this.element):null)??
      visibleText(this.element).replace(/\r\n?/gu,'\n');
  }
  get selection() {
    const node=this.element,selection=node.ownerDocument.getSelection();
    if(!selection?.rangeCount||!node.contains(selection.focusNode)||!node.contains(selection.anchorNode))return null;
    const offset=(child,end)=>{
      const start=this.textOffsets?.get(child);
      if(start!==undefined)return start+end;
      // A prefix ending at the beginning of a block omits its leading newline
      // in innerText. Measure with a sentinel at the exact DOM position.
      const doc=node.ownerDocument,path=[];
      for(let current=child;current!==node;current=current.parentNode)
        path.push(Array.prototype.indexOf.call(current.parentNode.childNodes,current));
      const box=node.cloneNode(true);
      box.removeAttribute('id');box.removeAttribute('contenteditable');
      box.style.cssText='position:fixed;left:-100000px;white-space:pre-wrap;opacity:0';
      let boundary=box;
      for(const index of path.reverse())boundary=boundary.childNodes[index];
      let sentinel='\uFFFF';
      while(box.textContent.includes(sentinel))sentinel+='\uFFFF';
      const range=doc.createRange();range.setStart(boundary,end);range.collapse(true);
      range.insertNode(doc.createTextNode(sentinel));
      doc.body.append(box);
      try{return box.innerText.indexOf(sentinel)}finally{box.remove()}
    };
    const head=offset(selection.focusNode,selection.focusOffset);
    const anchor=selection.isCollapsed?head:offset(selection.anchorNode,selection.anchorOffset);
    return head>=0&&anchor>=0?{anchor,head}:null;
  }
  affinityAt(offset) {
    return this.affinityOffset===offset?this.affinity:null;
  }
  textPosition(offset) {
    const node=this.element;
    for(const block of node.children){
      const length=block.textContent.length;
      if(offset>length){offset-=length+1;continue}
      const walker=document.createTreeWalker(block,NodeFilter.SHOW_TEXT);
      let text;
      while((text=walker.nextNode())&&offset>text.length)offset-=text.length;
      return text?[text,offset]:[block,0];
    }
    return [node,node.childNodes.length];
  }
  select(offset,row,anchor=offset,verticalX=null,affinity=null) {
    this.verticalX=verticalX;
    this.affinity=affinity;
    this.affinityOffset=affinity==null?null:offset;
    const node=this.element,selection=node.ownerDocument.getSelection();
    this.preferredRow=row;
    node.focus({preventScroll:true});
    const head=this.textPosition(offset),start=anchor===offset?head:this.textPosition(anchor);
    selection.setBaseAndExtent(...start,...head);
  }
  initialize(entry) {
    const node=this.element,fragment=document.createDocumentFragment(),rows=entry.rows;
    // position() scales the host's first line height. Relative values keep the
    // current DOM draft, including its selection, aligned when zoom changes.
    const relativeLength = points => `${points / rows[0].line.height}em`;
    const left=Math.min(...rows.map(r=>r.line.x));
    const rtl=rows.every(row=>isRTLLine(row.line));
    const right=rtl?Math.max(...rows.map(r=>r.line.x+r.line.width)):0;
    node.dir=entry.bidiLayout?.base??(rtl?'rtl':'ltr');
    const newBlock=()=>{const block=document.createElement('div');fragment.append(block);return block};
    let block=newBlock(),cursor=0;
    const literal=end=>{
      const parts=entry.text.slice(cursor,end).split('\n');
      for(const [i,part] of parts.entries()){
        if(i){if(!block.hasChildNodes())block.append(document.createElement('br'));block=newBlock()}
        if(part)block.append(document.createTextNode(part));
      }
      cursor=end;
    };
    if(entry.bidiLayout){
      const run=rows[0].line.runs[0];
      block.style.fontFamily=JSON.stringify(run.font)+', Arial, serif';
      block.style.fontSize=relativeLength(run.size);
      for(const {end,family,underline,isolate} of entry.bidiLayout.spans??[]){
        const span=document.createElement('span');
        if(family)span.style.fontFamily=family;
        if(underline)span.style.textDecoration='underline';
        if(isolate){span.dir='ltr';span.style.unicodeBidi='isolate'}
        span.textContent=entry.text.slice(cursor,end);
        block.append(span);
        cursor=end;
      }
    }
    for(const [i,row] of (entry.multiPage||entry.readOnly||entry.bidiLayout?[]:rows).entries()){
      literal(row.start);
      if(!block.hasChildNodes()){
        const indent=rtl?right-row.line.x-row.line.width:row.line.x-left;
        block.style.textIndent=relativeLength(indent);
        if(i){
          const previous=rows[i-1].line;
          block.style.paddingTop=relativeLength(Math.max(0,row.line.y-previous.y-previous.height*1.2));
        }
      }
      let column=0;
      for(const [j,run] of row.line.runs.entries()){
        if(j)column++;
        const end=row.offsets[column+(run.text??row.line.text).length];
        const span=document.createElement('span');
        span.textContent=entry.text.slice(cursor,end);cursor=end;
        span.style.fontFamily=run.font?JSON.stringify(run.font)+', serif':'serif';
        span.style.fontSize=relativeLength(run.size);
        block.append(span);column+=(run.text??row.line.text).length;
      }
    }
    literal(entry.text.length);
    if(!block.hasChildNodes())block.append(document.createElement('br'));
    this.textOffsets=null;
    this.paragraphDeletion=false;
    node.replaceChildren(fragment);
  }
  dispose() {
    this.element.removeEventListener('input',this.invalidateTextOffsets,true);
    this.element.removeEventListener('compositionstart',this.invalidateTextOffsets,true);
    this.clearDraftHit();
    this.draft.remove();
    this.markers.remove();
    this.element.classList.remove('pdf-typing-draft');
  }
  refresh() {
    const value=this.value, changed=value!==this.entry.text;
    if(this.boundaryText!==value){
      this.boundaryText=value;
      this.caretBoundaries=graphemeBoundaries(value);
    }
    this.textOffsets=simpleTextOffsets(this.element,value);
    this.draftRows = changed && !this.unmapped
      ? paintInlineDraft(this.draft, this.page, this.entry, value, this.scale, this.preferredRow)
      : null;
    this.draft.hidden=!this.draftRows;
    this.updateDraftHit();
    this.element.classList.toggle('pdf-typing-draft', this.unmapped || (changed && !this.draftRows));
    this.drawSelection();
  }
  clearDraftHit() {
    if(this.draftHit){
      this.draftHit.style.minWidth='';
      this.draftHit.style.marginLeft='';
      this.draftHit=null;
    }
  }
  updateDraftHit() {
    this.clearDraftHit();
    for(const row of this.draftRows||[]){
      const line=row.line.originalLine||row.line;
      const [begin,end]=row.clusters?[row.clusters[0].left,row.clusters.at(-1).right]:
        [row.stops[0],row.stops.at(-1)];
      const left=Math.min(line.x,begin,end),right=Math.max(line.x+line.width,begin,end);
      const hit=this.page.inlineLineHits?.get(line);
      if(hit&&(left<line.x||right>line.x+line.width)){
        hit.style.marginLeft=(left-line.x)*this.scale+'px';
        hit.style.minWidth=(right-left)*this.scale+'px';
        this.draftHit=hit;
        break;
      }
    }
  }
  mappedRow(row) {
    return this.draftRows?.find(item=>item.line===row.line)||row;
  }
  caretColumnFilter(row) {
    if(row.caretColumns===undefined)row.caretColumns=graphemeBoundaries(row.line.text);
    const boundaries=this.caretBoundaries,columns=row.caretColumns;
    return columns||boundaries?index=>(!columns||columns.has(index))&&(!boundaries||boundaries.has(row.offsets[index])):null;
  }
  offsetAt(row,x) {
    const mapped=this.mappedRow(row);
    if(mapped.clusters)return bidiCaretAtX(mapped.clusters,x)?.offset??null;
    if(mapped.line.prefixLength&&x<mapped.stops[0])return null;
    const column=caretOffset(mapped.stops,x,this.caretColumnFilter(mapped));
    return column===null?null:mapped.offsets[column];
  }
  wordAt(row,x) {
    const mapped=this.mappedRow(row),{stops,offsets}=mapped;
    if(mapped.clusters){
      const cluster=mapped.clusters.find(({left,right})=>left<=x&&x<right);
      return cluster?wordRangeAt(this.value,cluster.start,this.caretBoundaries):null;
    }
    if(mapped.line.prefixLength&&x<stops[0])return null;
    const allowed=this.caretColumnFilter(mapped);
    // Synthetic PDF spaces and hyphens have no authored interval.
    const offset=caretInterval(stops,offsets,x,allowed);
    return offset===null?null:wordRangeAt(this.value,offset,this.caretBoundaries);
  }
  clearSelection() { this.markers.replaceChildren(); }
  rowAt(offset,rows=this.draftRows||this.entry.rows) {
    const contains=row=>row.start<=offset&&offset<=row.end;
    return rows.find(row=>row.line===this.preferredRow?.line&&contains(row))||rows.find(contains)
      ||rows.findLast(row=>row.end<offset)||rows[0];
  }
  navigate(key,extend=false) {
    if(this.element.classList.contains('pdf-typing-draft'))return false;
    const selection=this.selection;
    const edge=key==='Home'||key==='End';
    if(!selection||(!edge&&selection.anchor!==selection.head))return false;
    const rows=this.draftRows||this.entry.rows,row=this.rowAt(selection.head,rows);
    if(edge){
      const home=key==='Home';
      if(row.clusters){
        const leftEdge=home!==(row.base==='rtl');
        const point=bidiCaretAtX(row.clusters,leftEdge?row.clusters[0].left:row.clusters.at(-1).right);
        this.select(point.offset,row,extend?selection.anchor:point.offset,null,point.affinity);
        this.drawSelection();
        return true;
      }
      let offset=home?row.start:row.end;
      if(this.caretBoundaries&&!this.caretBoundaries.has(offset))
        offset=this.offsetAt(row,home?row.stops[0]:row.stops.at(-1));
      if(offset===null)return false;
      this.select(offset,row,extend?selection.anchor:offset);
    }else{
      if(row.clusters)return false;
      const target=rows[rows.indexOf(row)+(key==='ArrowUp'?-1:1)];
      const col=row.offsets.findIndex(offset=>offset>=selection.head);
      const x=this.verticalX??(col<0?row.stops.at(-1):row.stops[col]);
      if(!Number.isFinite(x))return false;
      if(!target)return {edgeX:x};
      const offset=this.offsetAt(target,x);
      if(offset===null)return false;
      this.select(offset,target,offset,x);
    }
    this.drawSelection();
    return true;
  }
  drawSelection() {
    const node=this.element;
    if(node.ownerDocument.activeElement!==node||node.classList.contains('pdf-typing-draft')){
      this.clearSelection();
      return;
    }
    const selection=this.selection;
    if(!selection){this.clearSelection();return}
    const rows=this.draftRows||this.entry.rows;
    const onPage=row=>!this.entry.multiPage||row.line.page===this.page.number;
    const {anchor,head}=selection, start=Math.min(anchor,head), end=Math.max(anchor,head);
    const fragment=node.ownerDocument.createDocumentFragment();
    const draw=(row,from,to,caret=false)=>{
      fragment.append(inlineSelectionMark(node.ownerDocument,row,from,to,this.scale,caret,this.affinityAt(from)));
    };
    if(start===end){
      const row=this.rowAt(head,rows);
      if(row&&onPage(row))draw(row,head,head,true);
    }else{
      for(const row of rows){
        if(!onPage(row))continue;
        const from=Math.max(row.start,start),to=Math.min(row.end,end);
        if(to>from)draw(row,from,to);
      }
    }
    this.markers.replaceChildren(fragment);
  }
  insert(text) {
    // Chromium dispatches a real input event and keeps this operation in the
    // browser's typing history (and replaces any active selection).
    return this.element.ownerDocument.execCommand('insertText',false,text);
  }
  deleteSelection(expectedParagraphDraft){
    const deleted=this.element.ownerDocument.execCommand('delete');
    if(deleted&&expectedParagraphDraft!==undefined&&this.value!==expectedParagraphDraft&&
        paragraphDraftText(this.element)===expectedParagraphDraft){
      this.paragraphDeletion=true;
      this.refresh();
    }
    return deleted;
  }
  // Rebind the editor to the accepted PDF layout. A newer draft or live
  // composition keeps its DOM and caret until that text has been verified.
  adoptPage(page,entry,scale,scroller,{composing=false}={}) {
    const active=this.element.ownerDocument.activeElement===this.element;
    const selection=active?this.selection:null;
    const oldIndex=this.entry.rows.indexOf(this.preferredRow);
    const preferTrailing=selection&&this.preferredRow&&selection.head===this.preferredRow.end&&
      selection.head!==this.preferredRow.start;
    const reset=!composing&&this.value===entry.text;
    const affinity=selection?this.affinityAt(selection.head):null;
    const restored=reset&&affinity!=null?reprojectRangePointInEntry(entry,{entry:this.entry,
      offset:selection.head,row:this.rowAt(selection.head),affinity}):null;
    this.preferredRow=entry.rows[Math.min(Math.max(0,oldIndex),entry.rows.length-1)];
    if(reset){
      this.initialize(entry);
      if(selection){
        // When a stop belongs to both rows, keep its side of the wrap.
        const onRow=row=>row.start<=selection.head&&selection.head<=row.end;
        this.preferredRow=restored?.row||(preferTrailing?entry.rows.find(onRow):entry.rows.findLast(onRow))||
          this.preferredRow;
      }
    }
    this.position(page,entry,scale,scroller);
    if(!selection)return null;
    const row=this.rowAt(selection.head);
    if(reset){
      this.select(selection.head,row,selection.anchor,this.verticalX,restored?.affinity);
      this.drawSelection();
    }
    return row;
  }
  position(page,entry,scale,scroller) {
    const node=this.element;
    const rows=entry.rowsByPage?.get(page.number)??entry.rows;
    const lines=rows.map(row=>row.nativeBounds ?? row.line);
    const first=lines[0],last=lines.at(-1),rect=page.shell.getBoundingClientRect(),viewport=scroller.getBoundingClientRect();
    const left=Math.min(...lines.map(l=>l.x)),natural=first.height*1.2;
    const soft=rows.filter(r=>entry.text[r.end]===' ').map(r=>r.line.x+r.line.width);
    const lineRight=Math.max(...lines.map(l=>l.x+l.width));
    const right=node.dir==='rtl'||soft.length?lineRight:Math.max(rect.width/scale-left,lineRight);
    const next=page.lines.find(l=>l.y>last.y+1);
    const maxHeight=(next?next.y:rect.height/scale)-first.y;
    const prefix=first.prefixLength?(first.x-left)*scale:0;
    const firstRowHeight=Math.min(natural,lines[1]?.y-first.y||natural)*scale;
    Object.assign(node.style,{left:rect.left-viewport.left+scroller.scrollLeft+left*scale+'px',
      top:rect.top-viewport.top+scroller.scrollTop+first.y*scale+'px',
      width:Math.max(1,(right-left)*scale+1)+'px',minHeight:Math.min(maxHeight,last.y-first.y+natural)*scale+'px',maxHeight:Math.max(natural,maxHeight)*scale+'px',
      fontSize:first.height*scale+'px',lineHeight:natural*scale+'px',
      clipPath:prefix>0?'polygon('+prefix+'px 0,100% 0,100% 100%,0 100%,0 '+firstRowHeight+'px,'+
        prefix+'px '+firstRowHeight+'px)':''});
    this.entry=entry;
    this.page=page;
    this.scale=scale;
    if(this.markers.parentNode!==page.shell)page.shell.append(this.draft,this.markers);
    this.refresh();
  }
}
