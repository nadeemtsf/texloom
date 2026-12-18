/** Compare shaped PDF letters and ligatures with ordinary typed Unicode. */
export const pdfSearchKey=value=>value.normalize('NFKC').toLocaleLowerCase().replace(/\s+/gu,' ');
const graphemes=new Intl.Segmenter(undefined,{granularity:'grapheme'});
const maxSearchCharacters=8_000_000;
/** Return original UTF-16 boundaries, even when normalization expands a glyph. */
export function pdfSearchRange(value,query,occurrence=0){
  const key=pdfSearchKey(value),needle=pdfSearchKey(query);if(!needle)return null;
  let at=-needle.length;for(let n=0;n<=occurrence;n++){at=key.indexOf(needle,at+needle.length);if(at<0)return null;}
  let offset=0,start,space=false;
  for(const {segment,index} of graphemes.segment(value)){
    const folded=pdfSearchKey(segment);
    const unit=space&&folded.startsWith(' ')?folded.slice(1):folded;
    if(!unit.length)continue;
    space=unit.endsWith(' ');
    const end=offset+unit.length;
    if(start===undefined&&at<end)start=index;
    if(start!==undefined&&at+needle.length<=end)return [start,index+segment.length];
    offset=end;
  }
  return null;
}
/** Search original PDF text, including pages not currently painted. */
export class PDFSearch {
  constructor({document,getView,notify}){
    Object.assign(this,{document,getView,notify});this.serial=0;this.navigation=0;this.matches=[];this.index=-1;
    this.workspaceAvailable=true;
    const $=id=>document.getElementById(id);this.input=$('pdf-query');this.count=$('pdf-matches');
    const next=$('pdf-find-next'),prev=$('pdf-find-prev');
    this.next=next;this.previous=prev;
    this.controls=new Set([this.input,next,prev]);
    const leaveSearch=()=>{this.cancelNavigation();this.keyboardOrigin=null};
    for(const control of this.controls)control.addEventListener('focusout',event=>{
      if(!this.controls.has(event.relatedTarget))leaveSearch();
    });
    document.addEventListener('pointerdown',event=>{
      if(!this.controls.has(event.target))leaveSearch();
    },{capture:true});
    document.defaultView?.addEventListener('blur',leaveSearch);
    this.input.oninput=event=>{
      if(!this.workspaceAvailable)return;
      this.reset({keepText:true});
      const navigation=this.navigation;
      if(!event?.isComposing)this.timer=setTimeout(()=>this.find(navigation===this.navigation?1:null),250);
    };
    this.input.addEventListener('compositionend',()=>this.input.oninput());
    this.input.onkeydown=event=>{
      if(!this.workspaceAvailable||event.isComposing)return;
      if(event.key==='Enter'){event.preventDefault();void this.step(event.shiftKey?-1:1)}
      else if(event.key==='Escape'){
        event.preventDefault();event.stopPropagation();
        this.input.value='';this.reset({keepText:true});
        const origin=this.keyboardOrigin;this.keyboardOrigin=null;
        const view=this.getView();
        if(origin&&view){
          if(origin.view===view&&origin.element?.isConnected&&!origin.element.closest('[hidden],[inert],:disabled'))
            origin.element.focus({preventScroll:true});
          if(document.activeElement===this.input)$('preview-scroll')?.focus({preventScroll:true});
        }
      }
    };
    next.onclick=()=>{if(!this.workspaceAvailable)return;next.focus({preventScroll:true});return this.step(1)};
    prev.onclick=()=>{if(!this.workspaceAvailable)return;prev.focus({preventScroll:true});return this.step(-1)};
    $('pdf-preview')?.addEventListener('keydown',event=>{
      if(!this.workspaceAvailable||event.defaultPrevented||event.isComposing||!event.ctrlKey||event.altKey||event.metaKey||event.shiftKey||
          event.key.toLowerCase()!=='f')return;
      event.preventDefault();event.stopPropagation();
      if(!this.controls.has(event.target))this.keyboardOrigin={element:document.activeElement,view:this.getView()};
      this.input.focus({preventScroll:true});
      this.input.select();
    },{capture:true});
  }
  cancelNavigation(){
    this.navigation++;
    this.pendingIndex=null;
    if(this.pending)this.pending.direction=null;
  }
  setWorkspaceAvailable(available){
    if(this.workspaceAvailable===available)return;
    this.workspaceAvailable=available;
    this.input.disabled=this.next.disabled=this.previous.disabled=!available;
    if(available)return;
    // Home can return to the very same PDF. Invalidate work even if the view survives.
    this.cancelPending();
    this.keyboardOrigin=null;
  }
  cancelPending(){
    clearTimeout(this.timer);
    if(this.pending)this.count.textContent='';
    this.serial++;this.cancelNavigation();
    this.pending=null;
  }
  reset({keepText=false}={}){
    this.cancelPending();
    if(!keepText){
      this.textCache=null;
      if(this.keyboardOrigin)this.keyboardOrigin={};
    }
    this.searchedView=null;this.searchedQuery='';
    this.matches=[];this.index=-1;this.count.textContent='';
    globalThis.CSS?.highlights?.delete('texloom-search');
    this.document.querySelectorAll('.pdf-search-match').forEach(e=>e.classList.remove('pdf-search-match'));
  }
  suspend(){
    const view=this.getView(),query=pdfSearchKey(this.input.value.trim());
    const buildId=view?.result?.build_id;
    const saved=buildId&&this.searchedView===view&&this.searchedQuery===query?
      {buildId,query,matches:this.matches,index:this.index}:null;
    this.keyboardOrigin=null;this.reset();
    return saved;
  }
  async restore(saved){
    const view=this.getView(),query=pdfSearchKey(this.input.value.trim());
    if(!saved||saved.buildId!==view?.result?.build_id||saved.query!==query)return this.find(null);
    this.reset();
    this.searchedView=view;this.searchedQuery=query;this.matches=saved.matches;this.index=saved.index;
    const match=this.matches[this.index],page=match&&view.pages[match.page-1];
    if(page&&this.highlight(page,match.occurrence,{scroll:false}))page.shell.classList.add('pdf-search-match');
    this.reportMatches();
  }
  refreshFocused(){
    if(this.controls.has(this.document.activeElement))return this.find(null);
  }
  reportMatches(){
    const length=this.matches.length;
    this.count.textContent=this.index>=0?(this.index+1)+' / '+length:
      length===1?'1 match':length>1?length+' matches':'No matches';
  }
  async find(direction=1){
    if(!this.workspaceAvailable)return;
    clearTimeout(this.timer);
    const query=pdfSearchKey(this.input.value.trim()),view=this.getView();
    if(!this.controls.has(this.document.activeElement))direction=null;
    const pending=this.pending;
    if(pending?.query===query&&pending.view===view){
      if(direction!==null)pending.direction=direction;
      return pending.promise;
    }
    this.reset({keepText:true});
    if(!query||!view)return;
    if(query.length>256){this.count.textContent='Use at most 256 characters';return;}
    const search={query,view,direction,serial:this.serial};
    this.pending=search;
    search.promise=this.scan(search);
    return search.promise;
  }
  searchPageText(view,pageNumber){
    if(this.textCache?.view!==view)this.textCache={view,pages:new Map(),characters:0};
    const cache=this.textCache,existing=cache.pages.get(pageNumber);
    if(existing)return existing;
    const pending=(async()=>{
      const page=await view.pdf.getPage(pageNumber);
      if(this.textCache!==cache)return '';
      const content=await page.getTextContent();
      if(this.textCache!==cache)return '';
      const text=pdfSearchKey(content.items.filter(item=>typeof item.str==='string')
        .map(item=>item.str+(item.hasEOL?' ':'')).join(''));
      if(cache.characters+text.length>maxSearchCharacters)
        throw Error('Search exceeds the eight-million-character limit. Narrow the project.');
      cache.characters+=text.length;
      return text;
    })().catch(error=>{cache.pages.delete(pageNumber);throw error});
    cache.pages.set(pageNumber,pending);
    return pending;
  }
  async scan(search){
    const {query,view,serial}=search;
    const current=()=>serial===this.serial&&view===this.getView();
    this.count.textContent='Searching…';
    const matches=[];
    try{
      for(let n=1;n<=view.pageCount;n++){
        const value=await this.searchPageText(view,n);
        if(!current())return;
        let at=0,occurrence=0;
        while((at=value.indexOf(query,at))>=0){
          matches.push({page:n,offset:at,occurrence:occurrence++});
          at+=query.length;
          if(matches.length>=10000)break;
        }
        if(matches.length>=10000)break;
      }
      if(!current())return;
      this.pending=null;
      this.searchedQuery=query;this.searchedView=view;this.matches=matches;
      this.reportMatches();
      if(matches.length&&search.direction!==null)await this.step(search.direction);
    }catch(error){
      if(current()){this.count.textContent='Search unavailable';this.notify(String(error?.message||error))}
    }finally{
      if(this.pending===search)this.pending=null;
    }
  }
  async step(direction){
    if(!this.workspaceAvailable||!this.controls.has(this.document.activeElement))return;
    const query=pdfSearchKey(this.input.value.trim()),view=this.getView();
    if(this.searchedQuery!==query||this.searchedView!==view)return this.find(direction);
    if(!this.matches.length)return;
    const serial=this.serial,navigation=++this.navigation,length=this.matches.length;
    const previous=this.pendingIndex??this.index;
    const index=previous<0?(direction<0?length-1:0):(previous+direction+length)%length;
    this.pendingIndex=index;
    const match=this.matches[index];
    const current=()=>serial===this.serial&&navigation===this.navigation&&view===this.getView()&&
      this.controls.has(this.document.activeElement);
    try{await view.ensurePage?.(match.page);if(!current())return;
      const page=view.pages[match.page-1];
      if(!page?.shell.isConnected)return;
      this.index=index;
      this.document.querySelectorAll('.pdf-search-match').forEach(e=>e.classList.remove('pdf-search-match'));
      page.shell.classList.add('pdf-search-match');page.shell.scrollIntoView({block:'center'});
      this.highlight(page,match.occurrence);
      this.reportMatches();
    }catch(error){if(current())this.notify(String(error?.message||error))}
    finally{if(navigation===this.navigation)this.pendingIndex=null}
  }
  highlight(page,occurrence,{scroll=true}={}){
    globalThis.CSS?.highlights?.delete('texloom-search');
    const parts=[];
    for(const element of page.shell.querySelectorAll('.textLayer span,.textLayer br')){
      // PDF.js pairs an explicit hasEOL item with a break in the DOM. A
      // boundary between styled spans can also sit inside a single word.
      if(element.nodeName==='BR')parts.push({text:' ',node:null});
      else if(element.firstChild?.nodeType===3)parts.push({text:element.firstChild.data,node:element.firstChild,element});
    }
    const bounds=pdfSearchRange(parts.map(part=>part.text).join(''),this.input.value.trim(),occurrence);
    if(!bounds)return;
    const find=(offset,end=false)=>{
      for(const part of parts){
        const length=part.text.length;
        if(part.node&&(offset<length||end&&offset===length))return {part,offset};
        offset-=length;
      }
      return null;
    };
    const start=find(bounds[0]),end=find(bounds[1],true);
    if(!start||!end)return;
    if(globalThis.CSS?.highlights&&globalThis.Highlight){
      const range=this.document.createRange();
      range.setStart(start.part.node,start.offset);range.setEnd(end.part.node,end.offset);
      CSS.highlights.set('texloom-search',new Highlight(range));
    }
    if(scroll)start.part.element.scrollIntoView({block:'center'});
    return true;
  }
}
