import {readPDFPageText} from './pdf-document.js';

export class PDFPageActions {
  constructor({document,scroller,count,getContext,currentPage,copyText,notify}){
    Object.assign(this,{scroller,count,getContext,currentPage,copyText,notify});
    const by=id=>document.getElementById(id);
    this.dialog=by('pdf-page-dialog');this.input=by('pdf-page-number');
    this.limit=by('pdf-page-limit');this.copy=by('pdf-copy-page');
    this.request=0;
    this.count.onclick=()=>this.open();
    this.copy.onclick=()=>this.copyPage();
    by('pdf-page-cancel').onclick=()=>this.dialog.close();
    this.dialog.addEventListener('close',()=>{if(!this.dialog.open)this.selected=null});
    by('pdf-page-form').onsubmit=event=>{event.preventDefault();this.go()};
    by('pdf-preview').addEventListener('keydown',event=>{
      if(event.defaultPrevented||event.isComposing||!event.ctrlKey||event.shiftKey||event.altKey||event.metaKey||
          event.key.toLowerCase()!=='g'||event.target?.closest?.('input,textarea,select,[contenteditable]'))return;
      if(this.open()){event.preventDefault();event.stopPropagation()}
    },{capture:true});
  }

  update(){
    const {view,mode}=this.getContext(),pages=view?.pageCount??0;
    if(mode!==this.mode){this.mode=mode;this.request++}
    this.count.disabled=!pages;
    const label=pages?'Go to PDF page, '+pages+(pages===1?' page':' pages'):'Go to PDF page';
    if(this.count.getAttribute('aria-label')!==label)this.count.setAttribute('aria-label',label);
    this.copy.classList.toggle('hidden',mode!=='read');
    this.copy.disabled=mode!=='read'||!pages;
  }

  current(context){
    const current=this.getContext();
    return current.view===context.view&&current.generation===context.generation&&current.epoch===context.epoch;
  }

  open(){
    const context=this.getContext(),{view}=context;
    if(!view||this.dialog.open)return false;
    this.selected=context;
    this.input.max=String(view.pageCount);
    this.input.value=String(this.currentPage(view));
    this.limit.textContent=view.pageCount===1?'1 page':'Pages 1 to '+view.pageCount;
    this.dialog.showModal();
    this.input.select();
    return true;
  }

  go(){
    const context=this.selected;
    if(!context||!this.current(context)){this.dialog.close();return}
    const page=this.input.valueAsNumber;
    const destination=Number.isInteger(page)&&page>0?context.view.pages[page-1]:null;
    if(!destination)return;
    this.dialog.close();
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
