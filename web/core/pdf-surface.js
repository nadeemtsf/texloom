import {extractTextGeometry,union} from './geometry.js';
import {loadPDFDocument} from './pdf-document.js';
import {prepareLongPDF} from './long-pdf.js';
import {preparePagedPDF} from './pdf-page-view.js';

export function selectionReasonForPage(page,viewport){
  return viewport.rotation!==0||page.view[0]!==0||page.view[1]!==0||page.userUnit!==1?
    'Visual selection for rotated, cropped or scaled PDF pages is not verified. Read text and source editing remain available.':null;
}

/** Prepare a complete PDF view offscreen. Publishing it is a separate operation. */
export async function preparePDFView(pdfjs,result,{
  width,zoom=0,mode='select',signal,lazy=false,inlineGeometry=false,workerStartup,initialPage
}={}) {
  const options={data:new Uint8Array(result.pdf),
    cMapUrl:new URL('/pdfjs/cmaps/',location.href).href,cMapPacked:true,
    standardFontDataUrl:new URL('/pdfjs/standard_fonts/',location.href).href,wasmUrl:new URL('/pdfjs/wasm/',location.href).href};
  const pdf=await loadPDFDocument(pdfjs,options,await workerStartup?.take());
  try{return await prepareLoadedPDF(pdfjs,pdf,result,{width,zoom,mode,signal,lazy,inlineGeometry,initialPage})}
  catch(error){try{await pdf.destroy()}catch{}throw error}
}

export async function prepareLoadedPDF(pdfjs,pdf,result,{
  width,zoom=0,mode='select',signal,lazy=false,inlineGeometry=false,initialPage
}={}) {
  const long=lazy&&pdf.numPages>20;
  const geometry=async(page,base,item,view)=>{
    const text=await page.getTextContent({includeMarkedContent:true});
    const geometry=extractTextGeometry(text.items,text.styles,item.number,base.height);
    if(!long){
      for(const id of geometry.unclosed)view.unclosed.add(id);
      for(const [id,bounds] of geometry.objects){
        const existing=view.objects.get(id);
        if(existing){existing.pages.add(item.number);Object.assign(existing,union([existing,bounds]));existing.runs.push(...bounds.runs);existing.instances+=bounds.instances}
        else view.objects.set(id,{...bounds,pages:new Set([item.number])});
      }
    }
    const reason=selectionReasonForPage(page,base);
    Object.assign(item,{lines:geometry.lines,runs:geometry.runs,inlineReason:reason});
    if(!long)item.selectionReason=reason;
  };
  if(long)return prepareLongPDF(pdfjs,pdf,result,{
    width,zoom,mode,signal,initialPage,geometry:inlineGeometry?geometry:null
  });
  return preparePagedPDF(pdfjs,pdf,result,{width,zoom,mode,signal,geometry});
}

export function capturePDFScrollAnchor(elements){
  const viewport=elements.scroller.getBoundingClientRect(),center=(viewport.top+viewport.bottom)/2;
  const shells=elements.pages.children;
  if(!shells.length||viewport.bottom<=viewport.top)return null;
  // Page shells form one ordered column, even with different page sizes.
  // Find the first bottom edge at or below the viewport midpoint.
  let low=0,high=shells.length-1;
  while(low<high){
    const middle=Math.floor((low+high)/2);
    if(shells[middle].getBoundingClientRect().bottom<center)low=middle+1;
    else high=middle;
  }
  const shell=shells[low],rect=shell.getBoundingClientRect();
  if(!(rect.height>0))return null;
  return {page:shell.dataset.page,fraction:Math.max(0,Math.min(1,(center-rect.top)/rect.height))};
}
export function restorePDFScrollAnchor(elements,anchor){
  if(!anchor||!Number.isFinite(anchor.fraction))return;
  const shells=elements.pages.children;
  const requested=Number(anchor.page);
  if(!shells.length||!Number.isSafeInteger(requested)||requested<1)return;
  const last=Number(shells[shells.length-1].dataset.page);
  const page=Math.min(requested,last);
  const shell=Array.prototype.find.call(shells,item=>Number(item.dataset.page)===page);
  if(!shell)return;
  const rect=shell.getBoundingClientRect(),viewport=elements.scroller.getBoundingClientRect();
  const fraction=Math.max(0,Math.min(1,anchor.fraction));
  elements.scroller.scrollTop+=rect.top+rect.height*fraction-(viewport.top+viewport.bottom)/2;
}
export function publishPDFView(prepared,elements,{preserveAnchor=false,readingAnchor=null}={}) {
  const anchor=preserveAnchor?(readingAnchor??capturePDFScrollAnchor(elements)):null;
  const scroll=elements.scroller.scrollTop;
  elements.pages.replaceChildren(...prepared.pages.map(page=>page.shell));
  elements.pages.classList.toggle('read-mode',prepared.mode==='read');
  elements.scroller.scrollTop=scroll;
  restorePDFScrollAnchor(elements,anchor);
  elements.count.textContent=prepared.pageCount+' '+(prepared.pageCount===1?'page':'pages');
  elements.empty.classList.add('hidden');
  prepared.mount?.({...elements,onError:error=>{elements.count.textContent=String(error?.message||error)}});
}

/** Retain a compiled view for another project without leaving its observer
 * connected to the active tab's viewport. Its page shells remain reusable. */
export function parkPDFView(view,elements){
  const position={anchor:capturePDFScrollAnchor(elements),top:elements.scroller.scrollTop,
    left:elements.scroller.scrollLeft};
  view.unmount();
  elements.pages.replaceChildren();
  return position;
}

export function returnPDFView(view,elements,position){
  publishPDFView(view,elements);
  elements.scroller.scrollLeft=position.left;
  elements.scroller.scrollTop=position.top;
  restorePDFScrollAnchor(elements,position.anchor);
}
