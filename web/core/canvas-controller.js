import {intersects,normalizedRectangle} from './geometry.js';
import {performanceOutcome} from './performance-diagnostics.js';
import {measuredCaretStops} from './inline-text.js';

/** DOM gestures are isolated from source edits and compilation. */
export class CanvasController {
  constructor({getSession,resolve,move,reorder,edit,inlineEdit,restoreInlineRangePage,releaseInlineRangePage,revealSource,selected,notify,eventWindow=globalThis.window,diagnostics=null}) {
    Object.assign(this,{getSession,resolve,move,reorder,edit,inlineEdit,restoreInlineRangePage,releaseInlineRangePage,revealSource,onSelected:selected,notify,eventWindow,diagnostics});
    this.view=null;this.selection=null;this.pending=0;this.hits=[];
    this.cancelGesture=null;this.pageHandlers=new Map();
    this.onEscape=e=>{if(e.key==='Escape'){this.cancelGesture?.();this.clear()}};
    document.addEventListener('keydown',this.onEscape);
    // Switching windows need not deliver pointercancel before the next release.
    // Keep the accepted selection, but discard any in-progress drag or marquee.
    this.onBlur=()=>this.cancelGesture?.();
    eventWindow?.addEventListener('blur',this.onBlur);
  }
  clear(){this.cancelGesture?.();this.pending++;this.selection=null;this.hits=[];this.drawFrame();this.onSelected(null)}
  bind(view) {
    this.cancelGesture?.();this.unbindPages();this.view=view;this.pending++;this.hits=[];
    if(!view){
      this.selection=null;this.onSelected(null);return;
    }
    if(view.loadDirectionalPage)view.pageVisible=page=>{
      void view.loadDirectionalPage(page.number).then(lines=>{
        if(this.view!==view)return;
        for(const line of lines){
          const item=view.inlineIndex.byLine.get(line);
          if(item)page.inlineLineHits?.get(line)?.setAttribute('data-inline-source',item.entry.file);
        }
      });
    };
    if(view.lazy){
      const measure=document.createElement('canvas').getContext?.('2d');
      view.pagePainted=page=>{
        if(this.view!==view)return;
        for(const line of page.lines){
          const mapped=view.inlineIndex?.byLine.get(line);
          if(mapped&&!mapped.row.clusters)mapped.row.stops=measuredCaretStops(mapped.row.line,measure);
        }
        this.bindPage(view,page);
        this.restoreInlineRangePage?.(view,page);
      };
      view.pageEvicted=page=>{
        this.unbindPage(page.shell);
        this.releaseInlineRangePage?.(view,page);
      };
      for(const page of view.pages)if(page.paintedVersion>=0)view.pagePainted(page);
    }else for(const page of view.pages)this.bindPage(view,page);
    if(this.selection?.kind==='object'){
      const object=(view.result.objects||[]).find(o=>o.id===this.selection.id),bounds=view.objects.get(this.selection.id);
      this.selection=object&&bounds?{...object,...bounds,kind:'object'}:null;
    }else this.selection=null;
    this.drawFrame();this.onSelected(this.selection);
  }
  bindPage(view,page) {
    const {shell,lines,number}=page;
    if(this.pageHandlers.has(shell))return;
    page.inlineLineHits=new WeakMap();
      for(const line of lines){
        const hit=document.createElement('button');hit.type='button';hit.className='line-hit';hit.tabIndex=-1;
        hit.setAttribute('aria-label','Select text: '+line.text);
        const editable=view.inlineIndex?.byLine.get(line);
        if(editable)hit.setAttribute('data-inline-source',editable.entry.file);
        page.inlineLineHits.set(line,hit);
        this.position(hit,line,view.scale);shell.append(hit);
        let plainClicks=0;
        const unmodified=e=>!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&!e.altKey;
        hit.onpointerdown=e=>{
          if(this.getSession().mode!=='inline')return;
          e.preventDefault();
          if(e.button!==0||e.pointerType!=='mouse'||!unmodified(e))plainClicks=0;
          if(e.button===0&&e.pointerType==='mouse'&&!e.ctrlKey&&!e.metaKey&&this.view===view){
            const handled=this.beginInlineSelection(e,line,page,view,hit,released=>{
              plainClicks=released&&unmodified(e)&&unmodified(released)?plainClicks+1:0;
            });
            // A refused plain click still moves focus to its destination.
            // Otherwise typing would continue in the previously active draft.
            if(!handled&&unmodified(e))hit.focus({preventScroll:true});
          }
        };
        hit.onclick=e=>{
          e.stopPropagation();
          if(this.getSession().mode==='inline'){
            if(this.view!==view)return;
            const x=e.detail===0?line.x:(e.clientX-shell.getBoundingClientRect().left)/view.scale;
            if(e.ctrlKey||e.metaKey)void this.revealSource(line,page,Math.max(line.x,Math.min(x,line.x+line.width)));
            else if(e.detail===0||e.pointerType!=='mouse')this.inlineEdit(line,page,x,{extend:e.shiftKey});
            return;
          }
          this.lastClick={time:performance.now(),x:e.clientX,y:e.clientY};
          this.selectHits(e.shiftKey?[...this.hits,line]:[line],number);
        };
        hit.ondblclick=e=>{
          e.stopPropagation();
          const mode=this.getSession().mode;
          if(mode==='select')this.selectHits([line],number,true);
          if(mode==='inline'&&this.view===view&&e.button===0&&unmodified(e)&&plainClicks>=2){
            e.preventDefault();
            const x=(e.clientX-shell.getBoundingClientRect().left)/view.scale;
            this.inlineEdit(line,page,x,{word:true});
          }
          plainClicks=0;
        };
      }
      const handler=event=>this.marquee(event,shell,lines,number);
      shell.addEventListener('pointerdown',handler);this.pageHandlers.set(shell,{handler,page});
  }
  unbindPage(shell) {
    if(this.inlineSelectionShell===shell)this.cancelGesture?.();
    const binding=this.pageHandlers.get(shell);
    if(!binding)return;
    shell.removeEventListener('pointerdown',binding.handler);
    delete binding.page.inlineLineHits;
    shell.querySelectorAll('.line-hit').forEach(hit=>hit.remove());
    this.pageHandlers.delete(shell);
  }
  unbindPages(){
    if(this.view?.pageVisible)this.view.pageVisible=null;
    if(this.view?.lazy){this.view.pagePainted=null;this.view.pageEvicted=null}
    for(const shell of this.pageHandlers.keys())this.unbindPage(shell);
  }
  beginInlineSelection(event,line,page,view,hit,recordClick){
    this.cancelGesture?.();
    const {pointerId,clientX,clientY}=event,{shell}=page;
    const x=(clientX-shell.getBoundingClientRect().left)/view.scale;
    const trace = event.isTrusted && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey ?
      this.diagnostics?.begin('pdf-caret-entry', event.timeStamp) : null;
    let moved = false;
    let select;
    try {
      select = this.inlineEdit(line, page, x, { extend: event.shiftKey, drag: true });
    } catch (error) {
      trace?.finish(performanceOutcome(error));
      throw error;
    }
    if (trace) {
      const host = document.activeElement;
      const initial = document.getSelection();
      if ((select === true || typeof select === 'function') && host?.matches('.pdf-typing') &&
        host.isContentEditable && initial?.isCollapsed && host.contains(initial.anchorNode)) {
        const { anchorNode, anchorOffset } = initial;
        const scale = view.scale;
        trace.mark('selection-ready');
        trace.finish('selected', {
          paint: true,
          isCurrent: () => {
            const selection = document.getSelection();
            return !moved && this.view === view && view.scale === scale &&
              document.activeElement === host && document.hasFocus() && this.getSession().mode === 'inline' &&
              selection?.isCollapsed && selection.anchorNode === anchorNode && selection.anchorOffset === anchorOffset;
          },
        });
      } else {
        trace.finish('refused');
      }
    }
    if(typeof select!=='function'){recordClick();return select===true}
    const scroller=shell.closest?.('#preview-scroll');
    const animation=this.eventWindow;
    let lastPoint=null,frame=null;
    const selectPoint=(x,y)=>{
      if(this.view!==view){cancel();return}
      // Pointer capture keeps events on the first page. Hit-test the actual
      // position to choose another mounted page under the drag.
      const underPointer=document.elementFromPoint?.(x,y)?.closest?.('.pdf-page');
      const destination=this.pageHandlers.get(underPointer)?.page??page;
      const rect=destination.shell.getBoundingClientRect();
      if(!select((x-rect.left)/view.scale,(y-rect.top)/view.scale,destination))cancel();
    };
    const scrollFrame=()=>{
      frame=null;
      if(this.cancelGesture!==cancel||!lastPoint)return;
      const {x,y}=lastPoint,viewport=scroller.getBoundingClientRect();
      const edge=Math.min(36,(viewport.bottom-viewport.top)/3);
      if(edge<=0||x<viewport.left||x>=viewport.right||y<viewport.top-edge||y>=viewport.bottom+edge)return;
      const distance=y<viewport.top+edge?y-viewport.top-edge:
        y>viewport.bottom-edge?y-viewport.bottom+edge:0;
      if(!distance)return;
      const before=scroller.scrollTop;
      scroller.scrollTop+=Math.sign(distance)*Math.min(18,Math.ceil(18*Math.abs(distance)/edge));
      if(scroller.scrollTop===before)return;
      selectPoint(x,Math.min(viewport.bottom-1,Math.max(viewport.top+1,y)));
      scheduleScroll();
    };
    const scheduleScroll=()=>{
      if(scroller&&frame===null&&this.cancelGesture===cancel&&animation?.requestAnimationFrame)
        frame=animation.requestAnimationFrame(scrollFrame);
    };
    const move=e=>{
      if(e.pointerId!==pointerId)return;
      if(!moved&&Math.hypot(e.clientX-clientX,e.clientY-clientY)<3)return;
      moved=true;
      lastPoint={x:e.clientX,y:e.clientY};
      selectPoint(lastPoint.x,lastPoint.y);
      scheduleScroll();
    };
    const up=e=>{
      if(e.pointerId!==pointerId)return;
      move(e);
      if(this.cancelGesture===cancel){
        recordClick(!moved?e:null);
        clean();
      }
    };
    const cancel=e=>{
      if(e&&e.pointerId!==pointerId)return;
      recordClick();
      clean();
    };
    const clean=()=>{
      lastPoint=null;
      if(frame!==null)animation?.cancelAnimationFrame?.(frame);
      frame=null;
      view.inlineDragOrigin=null;
      for(const [name,handler] of listeners)shell.removeEventListener(name,handler);
      if(this.cancelGesture===cancel){this.cancelGesture=null;this.inlineSelectionShell=null}
      if(hit.hasPointerCapture?.(pointerId))hit.releasePointerCapture(pointerId);
    };
    const listeners=[['pointermove',move],['pointerup',up],['pointercancel',cancel],['lostpointercapture',cancel]];
    this.cancelGesture=cancel;this.inlineSelectionShell=shell;
    view.inlineDragOrigin=page.number;
    for(const [name,handler] of listeners)shell.addEventListener(name,handler);
    // Capture on the hit so Chromium keeps the click target on the line.
    hit.setPointerCapture(pointerId);
    return true;
  }
  position(el,r,scale){Object.assign(el.style,{left:r.x*scale+'px',top:r.y*scale+'px',width:Math.max(3,r.width*scale)+'px',height:Math.max(8,r.height*scale)+'px'})}
  fresh(){const s=this.getSession();return !!this.view&&s.result?.verification_eligible!==false&&!s.previewZooming&&!s.busy&&s.revision===s.compiled&&!s.client?.pending&&!s.client?.error&&!s.mutating&&!s.composing&&!s.opening}
  async selectHits(hits,page,edit=false){
    const mode=this.getSession().mode;
    if(mode!=='select')return;
    if(!this.fresh())return this.notify('Compile the current source before selecting layout objects. Read text remains available.');
    const reason=this.view.pages.find(p=>p.number===page)?.selectionReason;if(reason)return this.notify(reason);
    hits=[...new Map(hits.filter(h=>h.page===page).map(h=>[h.id,h])).values()];
    if(!hits.length||hits.length>64)return this.notify('Select between one and 64 adjacent text lines.');
    const serial=++this.pending,session=this.getSession(),buildId=session.result.build_id,revision=session.revision;
    const trace=this.diagnostics?.begin('source-selection');
    this.notify('Mapping selected text to its source…');
    try{
      const resolved=await this.resolve({buildId,page,hits,trace,points:hits.map(h=>({x:h.x+Math.min(h.width/2,15),y:h.baseline-h.height*0.35}))});
      const now=this.getSession();
      if(serial!==this.pending||revision!==now.revision||now.result?.build_id!==buildId||now.mode!==mode){trace?.finish('stale');return}
      if(now.sources[resolved.file]!==resolved.expected_source)throw new Error('The source changed. Select the text again.');
      const proof=resolved.proof;
      if(proof?.schema!==1||proof.build_id!==buildId||proof.page!==page)throw new Error('This selection has no current layout proof.');
      const mapped=proof.lines;
      const selection={...resolved,x:proof.x,y:proof.y,width:proof.width,height:proof.height,baselineRuns:proof.runs,baselineLines:proof.lines,page,kind:'source',unitKind:resolved.kind};
      this.hits=mapped;this.selection=selection;
      const frame=this.drawFrame();this.onSelected(this.selection);frame?.focus({preventScroll:true});
      trace?.mark('selection-ready');trace?.finish('selected',{paint:true,isCurrent:()=>serial===this.pending&&this.fresh()});
      this.notify(`Selected ${resolved.kind}${mapped.length>1?' · '+mapped.length+' visible lines':''}. Drag its frame or double-click to edit.`);
      if(edit)this.edit(this.selection);
    }catch(error){trace?.finish(performanceOutcome(error));if(serial===this.pending)this.notify(error.message||String(error))}
  }
  selectObject(id,{record=true}={}){
    const object=(this.view?.result.objects||[]).find(o=>o.id===id),bounds=this.view?.objects.get(id);
    if(!object||!bounds||!this.fresh()||this.getSession().mode==='read')return;
    const reason=this.view.pages.find(p=>p.number===bounds.page)?.selectionReason;if(reason)return this.notify(reason);
    if(bounds.instances!==1||bounds.pages.size!==1)return this.notify('This source object has multiple PDF instances. Use source editing.');
    const trace=record?this.diagnostics?.begin('object-selection'):null;
    this.pending++;this.hits=[];this.selection={...object,...bounds,kind:'object'};const frame=this.drawFrame();this.onSelected(this.selection);frame?.focus({preventScroll:true});
    const serial=this.pending;trace?.mark('selection-ready');trace?.finish('selected',{paint:true,isCurrent:()=>serial===this.pending&&this.fresh()});
    return this.selection;
  }
  drawFrame(){
    document.querySelectorAll('.source-selection-frame').forEach(el=>el.remove());
    if(!this.view)return;
    for(const [id,bounds] of this.view.objects){
      const page=this.view.pages.find(p=>p.number===bounds.page);if(!page||bounds.pages.size!==1||bounds.instances!==1||page.selectionReason)continue;
      let hit=[...page.shell.querySelectorAll('.text-object-hit')].find(el=>el.dataset.object===id);
      if(!hit){hit=document.createElement('button');hit.type='button';hit.dataset.object=id;page.shell.append(hit)}
      hit.className='text-object-hit';hit.replaceChildren();
      hit.setAttribute('aria-label','Select movable text '+id);this.position(hit,bounds,this.view.scale);
      hit.onclick=e=>{e.stopPropagation();if(this.selection?.id!==id)this.selectObject(id)};
      hit.ondblclick=e=>{e.stopPropagation();const selected=this.selectObject(id);if(selected)this.edit(selected)};
      hit.onpointerdown=null;hit.onkeydown=null;
    }
    const selection=this.selection;if(!selection)return;
    const page=this.view.pages.find(p=>p.number===selection.page);if(!page)return;
    const frame=selection.kind==='object'?[...page.shell.querySelectorAll('.text-object-hit')].find(el=>el.dataset.object===selection.id):document.createElement('div');
    if(!frame)return;
    frame.classList.add('text-object-frame');if(selection.kind==='source')frame.classList.add('source-selection-frame');frame.tabIndex=0;
    frame.setAttribute('role','button');frame.setAttribute('aria-label','Move selected text');this.position(frame,selection,this.view.scale);
    const label=document.createElement('span');label.className='object-frame-label';label.textContent=selection.kind==='source'?`Selected ${selection.unitKind} · drag to move`:'Text object · drag to move';frame.append(label);
    frame.onpointerdown=event=>this.drag(event,frame,selection);
    if(selection.kind==='source')frame.onclick=event=>{
      const last=this.lastClick;
      if(last&&performance.now()-last.time<500&&Math.hypot(event.clientX-last.x,event.clientY-last.y)<6){this.lastClick=null;this.edit(selection)}
    };
    frame.ondblclick=event=>{event.stopPropagation();this.edit(selection)};
    frame.onkeydown=event=>{
      const step=event.shiftKey?10:1,directions={ArrowLeft:[-step,0],ArrowRight:[step,0],ArrowUp:[0,-step],ArrowDown:[0,step]};
      if(event.altKey&&(event.key==='ArrowUp'||event.key==='ArrowDown')){
        event.preventDefault();this.reorderNearby(event.key==='ArrowUp');
      }else if(directions[event.key]){event.preventDefault();this.move(selection,...directions[event.key])}
      else if(event.key==='Enter'){event.preventDefault();this.edit(selection)}
    };
    page.shell.append(frame);return frame;
  }
  reorderDestinations(selection){
    if(!this.reorder||selection?.kind!=='source'||selection.unitKind!=='paragraph')return [];
    const page=this.view?.pages?.find(item=>item.number===selection.page);
    const selected=selection.baselineLines;
    if(!page||!selected?.length)return [];
    const first=selected[0],last=selected.at(-1);
    const firstIndex=page.lines.indexOf(first),lastIndex=page.lines.indexOf(last);
    if(firstIndex<0||lastIndex<0)return [];
    const candidates=[
      ...page.lines.slice(0,firstIndex).reverse().map(line=>({line,before:true})),
      ...page.lines.slice(lastIndex+1).map(line=>({line,before:false})),
    ];
    return candidates.map(({line,before})=>{
      const y=before?line.y-4:line.y+line.height+4;
      return {line,before,y};
    });
  }
  reorderNearby(before){
    if(!this.fresh())return;
    const selection=this.selection;
    const destination=this.reorderDestinations(selection).find(item=>item.before===before);
    if(destination)return this.reorder(selection,{...destination,wholeParagraph:true});
    this.notify('There is no neighboring paragraph in that direction.');
  }
  drag(event,frame,selection){
    if(event.button!==0||!this.fresh()||this.getSession().mode==='read')return;
    this.cancelGesture?.();const pointerId=event.pointerId;
    event.preventDefault();event.stopPropagation();frame.focus({preventScroll:true});frame.setPointerCapture(event.pointerId);
    const origin={x:event.clientX,y:event.clientY};let delta=null,previewMeasured=false,destination=null,cue=null;
    const factor=this.view.scale;
    const destinations=this.reorderDestinations(selection);
    const shell=this.view.pages?.find(page=>page.number===selection.page)?.shell;
    const destinationAt=e=>{
      if(e.altKey||!destinations.length||!shell)return null;
      const rect=shell.getBoundingClientRect(),x=(e.clientX-rect.left)/factor,y=(e.clientY-rect.top)/factor;
      return destinations.find(item=>Math.abs(y-item.y)<=6&&x>=item.line.x-20&&x<=item.line.x+item.line.width+20)||null;
    };
    const move=e=>{
      if(e.pointerId!==pointerId)return;
      const snap=v=>e.altKey?Math.round(v*100)/100:Math.round(v/2)*2;
      if(Math.hypot(e.clientX-origin.x,e.clientY-origin.y)<3&&!delta)return;
      const trace=previewMeasured?null:this.diagnostics?.begin('drag-preview');previewMeasured=true;
      delta={x:snap((e.clientX-origin.x)/factor),y:snap((e.clientY-origin.y)/factor)};
      frame.style.transform=`translate(${delta.x*this.view.scale}px,${delta.y*this.view.scale}px)`;
      frame.classList.add('dragging');
      if(destinations.length&&shell){
        destination=destinationAt(e);
        if(destination){
          if(!cue){
            cue=document.createElement('div');cue.className='paragraph-drop-line';
            shell.append(cue);
          }
          const {line,y:dropY}=destination;
          Object.assign(cue.style,{left:line.x*factor+'px',top:dropY*factor+'px',width:Math.max(40,line.width*factor)+'px'});
        }else{cue?.remove();cue=null}
      }
      trace?.mark('preview-updated');trace?.finish('feedback',{paint:true,isCurrent:()=>this.cancelGesture===cancel&&this.fresh()});
    };
    // A moving outline is honest feedback until target-only paint is proven.
    // Cropping the page would copy background ink; masking would erase it.
    const clean=()=>{cue?.remove();frame.style.transform='';frame.classList.remove('dragging');if(this.cancelGesture===cancel)this.cancelGesture=null};
    const unbind=()=>{frame.removeEventListener('pointermove',move);frame.removeEventListener('pointerup',up);frame.removeEventListener('pointercancel',cancel);frame.removeEventListener('lostpointercapture',cancel)};
    const cancel=e=>{if(e&&e.pointerId!==pointerId)return;unbind();clean()};const up=async e=>{
      if(e.pointerId!==pointerId)return;
      unbind();this.lastClick=null;
      const dropped=delta&&(Number.isFinite(e.clientX)?destinationAt(e):destination);
      try{
        if(!this.fresh())return;
        if(dropped)await this.reorder(selection,dropped);
        else if(delta&&(delta.x||delta.y))await this.move(selection,delta.x,delta.y,this.diagnostics?.begin('text-move'));
      }finally{clean()}
    };
    this.cancelGesture=cancel;frame.addEventListener('pointermove',move);frame.addEventListener('pointerup',up);frame.addEventListener('pointercancel',cancel);frame.addEventListener('lostpointercapture',cancel);
  }
  marquee(event,shell,lines,page){
    if(event.button!==0||event.target.closest('button,.block,.text-object-frame')||!this.fresh()||['inline','read'].includes(this.getSession().mode))return;
    this.cancelGesture?.();const pointerId=event.pointerId;
    const rect=shell.getBoundingClientRect(),scale=this.view.scale;
    const point=e=>({x:(e.clientX-rect.left)/scale,y:(e.clientY-rect.top)/scale}),origin=point(event);
    const box=document.createElement('div');box.className='marquee';shell.append(box);shell.setPointerCapture(event.pointerId);
    let bounds=null;
    const move=e=>{if(e.pointerId!==pointerId)return;bounds=normalizedRectangle(origin,point(e));this.position(box,bounds,scale)};
    const clean=()=>{box.remove();shell.removeEventListener('pointermove',move);shell.removeEventListener('pointerup',up);shell.removeEventListener('pointercancel',cancel);shell.removeEventListener('lostpointercapture',cancel);if(this.cancelGesture===cancel)this.cancelGesture=null};
    const cancel=e=>{if(e&&e.pointerId!==pointerId)return;clean()};const up=e=>{if(e.pointerId!==pointerId)return;clean();if(bounds&&bounds.width*scale>5&&bounds.height*scale>5)this.selectHits(lines.filter(l=>intersects(l,bounds)),page);else this.clear()};
    this.cancelGesture=cancel;shell.addEventListener('pointermove',move);shell.addEventListener('pointerup',up);shell.addEventListener('pointercancel',cancel);shell.addEventListener('lostpointercapture',cancel);
  }
  destroy(){this.cancelGesture?.();this.unbindPages();document.removeEventListener('keydown',this.onEscape);this.eventWindow?.removeEventListener('blur',this.onBlur);this.view=null;this.selection=null}
}
