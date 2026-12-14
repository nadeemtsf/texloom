import {readPDFPageText} from './pdf-document.js';

export class PDFPageActions {
  constructor({document,scroller,count,getContext,currentPage,copyText,notify}){
    Object.assign(this,{document,scroller,count,getContext,currentPage,copyText,notify});
    const by=id=>document.getElementById(id);
    this.dialog=by('pdf-page-dialog');this.input=by('pdf-page-number');
    this.limit=by('pdf-page-limit');this.copy=by('pdf-copy-page');
    this.request=0;
    this.count.onclick=()=>this.open(this.count);
    this.copy.onclick=()=>this.copyPage();
    by('pdf-page-cancel').onclick=()=>this.close();
    this.dialog.addEventListener('cancel',event=>{event.preventDefault();this.close()});
    this.dialog.addEventListener('close',()=>{if(!this.dialog.open)this.selected=null});
    by('pdf-page-form').onsubmit=event=>{event.preventDefault();this.go()};
    by('pdf-preview').addEventListener('keydown',event=>{
      if(event.defaultPrevented||event.isComposing||!event.ctrlKey||event.shiftKey||event.altKey||event.metaKey||
          event.key.toLowerCase()!=='g'||event.target?.closest?.('input,textarea,select,[contenteditable]'))return;
      if(this.open(document.activeElement)){event.preventDefault();event.stopPropagation()}
    },{capture:true});
  }

  update(){
    const {view,mode,generation}=this.getContext(),pages=view?.pageCount??0;
    if(mode!==this.mode){this.mode=mode;this.request++}
    this.count.disabled=!pages;
    const label=pages?'Go to PDF page, '+pages+(pages===1?' page':' pages'):'Go to PDF page';
    if(this.count.getAttribute('aria-label')!==label)this.count.setAttribute('aria-label',label);
    this.copy.classList.toggle('hidden',mode!=='read');
    this.copy.disabled=mode!=='read'||!pages;
    if(this.dialog.open&&(!view||this.selected?.context.generation!==generation))this.close();
  }

  current(context){
    const current=this.getContext();
    return current.view===context.view&&current.generation===context.generation&&current.epoch===context.epoch;
  }

  open(origin=this.document.activeElement){
    const context=this.getContext(),{view}=context;
    if(!view||this.document.querySelector('dialog[open]'))return false;
    this.selected={context,origin};
    this.input.max=String(view.pageCount);
    this.input.value=String(this.currentPage(view));
    this.limit.textContent=view.pageCount===1?'1 page':'Pages 1 to '+view.pageCount;
    this.dialog.showModal();
    this.input.select();
    return true;
  }

  close({restore=true}={}){
    const selected=this.selected;
    this.selected=null;
    if(this.dialog.open)this.dialog.close();
    const now=this.getContext();
    if(!restore||!selected||!now.view||now.generation!==selected.context.generation||
        this.document.activeElement!==this.document.body)return;
    const {origin,context}=selected;
    if(now.view===context.view&&origin?.isConnected&&!origin.closest('[hidden],[inert],:disabled'))
      origin.focus({preventScroll:true});
    if(this.document.activeElement===this.document.body)this.scroller.focus({preventScroll:true});
  }

  go(){
    const context=this.selected?.context;
    if(!this.dialog.open||!context)return;
    if(!this.current(context)){
      this.close();
      const now=this.getContext();
      if(now.view&&now.generation===context.generation)this.notify('The PDF changed. Reopen Go to PDF page.');
      return;
    }
    const page=this.input.valueAsNumber;
    const destination=Number.isInteger(page)&&page>0?context.view.pages[page-1]:null;
    if(!destination||!this.scroller.contains(destination.shell))return;
    this.close({restore:false});
    if(!this.current(context)||!this.scroller.contains(destination.shell))return;
    const {scroller}=this;
    scroller.focus({preventScroll:true});
    scroller.scrollTop+=destination.shell.getBoundingClientRect().top-scroller.getBoundingClientRect().top;
  }

  async copyPage(){
    const context=this.getContext(),{view,mode}=context;
    if(!view||mode!=='read')return;
    const page=this.currentPage(view),request=++this.request;
    const current=()=>request===this.request&&this.current(context)&&this.getContext().mode==='read';
    try{
      const text=await readPDFPageText(view.pdf,page);
      if(!current())return;
      if(!text.trim())return this.notify('Page '+page+' has no copyable text.');
      await this.copyText(text);
      if(current())this.notify('Copied text from page '+page+'.');
    }catch{if(current())this.notify('Could not copy page text. Select the text and try Copy.')}
  }
}
