import {measureBidiOrders,rtlAdvances} from './bidi-geometry.js';
import {isRTLLine} from './inline-text.js';

function replacement(before,after) {
  let start=0, oldEnd=before.length, end=after.length;
  while(start<oldEnd&&start<end&&before[start]===after[start])start++;
  while(oldEnd>start&&end>start&&before[oldEnd-1]===after[end-1]){oldEnd--;end--}
  return {start,oldEnd,text:after.slice(start,end)};
}

// Arabic vowel signs and Hebrew points can extend beyond the nominal PDF
// line. Include both the old and the new ink in the collision check.
function includeInk(box,metrics,anchor,baseline,ratio){
  const {actualBoundingBoxLeft:left,actualBoundingBoxRight:right,
    actualBoundingBoxAscent:ascent,actualBoundingBoxDescent:descent}=metrics;
  if(![left,right,ascent,descent].every(Number.isFinite))return;
  box.left=Math.min(box.left,anchor-left*ratio);
  box.right=Math.max(box.right,anchor+right*ratio);
  box.top=Math.min(box.top,baseline-ascent);
  box.bottom=Math.max(box.bottom,baseline+descent);
}

function prepareDraftCanvas(
  canvas,
  context,
  page,
  line,
  {left:leftEdge,right:rightEdge,top:topEdge,bottom:bottomEdge},
  scale,
  direction,
) {
  const pageWidth = Number(page.shell.dataset.pdfWidth);
  const pageHeight = Number(page.shell.dataset.pdfHeight);
  const ratio = globalThis.devicePixelRatio || 1;
  const pixelsPerPoint = ratio * scale;
  if (
    !Number.isFinite(pageWidth) ||
    leftEdge < 0 ||
    rightEdge + 0.5 > pageWidth ||
    topEdge < 0 ||
    bottomEdge > pageHeight ||
    !Number.isFinite(pixelsPerPoint) ||
    pixelsPerPoint <= 0
  ) {
    return null;
  }

  // Size and place the bitmap on the same page-relative pixel grid. Keeping a
  // fractional CSS width after rounding the bitmap would resample the text.
  const left = Math.floor(Math.max(0, leftEdge - 0.5) * pixelsPerPoint);
  const top = Math.floor(Math.max(0, topEdge - 0.5) * pixelsPerPoint);
  const right = Math.ceil((rightEdge + 0.5) * pixelsPerPoint);
  const bottom = Math.ceil((bottomEdge + 0.5) * pixelsPerPoint);
  const width = right - left;
  const height = bottom - top;
  if (
    width <= 0 ||
    height <= 0 ||
    page.lines.some(
      (other) =>
        other !== line &&
        other !== line.originalLine &&
        other.x < right / pixelsPerPoint &&
        other.x + other.width > left / pixelsPerPoint &&
        other.y < bottom / pixelsPerPoint &&
        other.y + other.height > top / pixelsPerPoint,
    )
  ) {
    return null;
  }

  canvas.width = width;
  canvas.height = height;
  Object.assign(canvas.style, {
    left: `${left / ratio}px`,
    top: `${top / ratio}px`,
    width: `${width / ratio}px`,
    height: `${height / ratio}px`,
  });
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.setTransform(pixelsPerPoint, 0, 0, pixelsPerPoint, -left, -top);
  context.fillStyle = '#111';
  context.textBaseline = 'alphabetic';
  context.direction = direction;
  context.textAlign = 'left';
  return true;
}

// Keep ordinary character edits on the verified line. Breaks, tabs and edits
// that cannot fit use the browser's normal multiline draft.
export function paintInlineDraft(canvas,page,entry,value,scale,preferredRow) {
  const edit=replacement(entry.text,value);
  if(/[\r\n\t]/u.test(edit.text))return null;
  const contains=row=>row.start<=edit.start&&edit.oldEnd<=row.end;
  const row=entry.rows.find(row=>row.line===preferredRow?.line&&contains(row))||entry.rows.find(contains);
  if(!row)return null;
  const line=row.line,rtl=isRTLLine(line),context=canvas.getContext('2d');
  if(!context)return null;
  if(entry.bidiLayout)return paintMixedDraft(canvas,context,page,entry,row,value,scale);
  const runs=[];
  let column=0;
  for(const [index,run] of line.runs.entries()){
    if(index)column++;
    const start=row.offsets[column];
    column+=(run.text??line.text).length;
    const end=row.offsets[column], text=entry.text.slice(start,end);
    if(!text||/[\t\n]/u.test(text))return null;
    runs.push({run,start,end,text,font:run.size+'px '+(run.font?JSON.stringify(run.font)+', serif':'serif')});
  }
  const affected=runs.find(item=>item.start<=edit.start&&edit.oldEnd<=item.end);
  if(!affected)return null;

  // Use the embedded fonts and preserve the PDF's horizontal scale per run.
  // Never position other rows using this draft's browser line boxes.
  const delta=value.length-entry.text.length;
  const box={left:line.x,right:line.x+line.width,top:line.y,bottom:line.y+line.height};
  context.direction=rtl?'rtl':'ltr';
  context.textAlign=rtl?'right':'left';
  context.textBaseline='alphabetic';
  let advance=0, sourceDelta=0;
  for(const item of runs){
    const {run,font,text}=item;
    context.font=font;
    const original=context.measureText(text),measured=original.width;
    if(!measured||!Number.isFinite(measured))return null;
    item.ratio=run.width/measured;
    item.anchor=rtl?run.x+run.width-advance:run.x+advance;
    item.offset=item.start+sourceDelta;
    item.draft=text;
    if(item===affected){
      item.draft=text.slice(0,edit.start-item.start)+edit.text+text.slice(edit.oldEnd-item.start);
      sourceDelta=delta;
    }
    if(rtl&&!isRTLLine({runs:[{direction:'rtl',text:item.draft}]}))return null;
    const draft=context.measureText(item.draft),width=draft.width*item.ratio;
    item.width=width;
    if(item===affected)advance+=width-run.width;
    if(rtl){
      box.left=Math.min(box.left,item.anchor-width);
      includeInk(box,original,run.x+run.width,run.baseline,item.ratio);
      includeInk(box,draft,item.anchor,run.baseline,item.ratio);
    }else box.right=Math.max(box.right,item.anchor+width);
  }
  if(!prepareDraftCanvas(canvas,context,page,line,box,scale,rtl?'rtl':'ltr'))return null;
  if(rtl)context.textAlign='right';
  const offsets=[],stops=[];
  for(const item of runs){
    context.font=item.font;
    context.save();
    context.translate(item.anchor,item.run.baseline);
    context.scale(item.ratio,1);
    context.fillText(item.draft,0,0);
    context.restore();
    const shaped=rtl?rtlAdvances(canvas.ownerDocument,item.draft,item.font):null;
    for(let index=0;index<=item.draft.length;index++){
      offsets.push(item.offset+index);
      const width=shaped?shaped[index]*item.width:context.measureText(item.draft.slice(0,index)).width*item.ratio;
      stops.push(item.anchor+(rtl?-width:width));
    }
  }
  return entry.rows.map(item=>{
    if(item===row)return {...item,end:item.end+delta,offsets,stops,caretColumns:null};
    if(item.start<row.end)return item;
    return {...item,start:item.start+delta,end:item.end+delta,offsets:item.offsets.map(offset=>offset+delta)};
  });
}

// Draw at the same baseline as the compiled line. Keep the other lines on
// the original PDF while the candidate is typeset and independently checked.
function paintMixedDraft(canvas,context,page,entry,row,value,scale){
  // Keep the browser's styled spans and its live composition together;
  // painting the entire row with the first PDF font would lose formatting.
  if(entry.bidiLayout.spans)return null;
  const {font,base,ratio,left,right}=entry.bidiLayout,{line}=row;
  const [order]=measureBidiOrders(canvas.ownerDocument,value,{font,bases:[base]});
  if(!order?.length)return null;
  context.font=font;
  context.direction=base;
  context.textBaseline='alphabetic';
  context.textAlign='left';
  const metrics=context.measureText(value),width=metrics.width*ratio;
  const anchor=base==='rtl'?right-width:left;
  if(!Number.isFinite(width)||width<=0)return null;
  const box={left:Math.min(line.x,anchor),right:Math.max(line.x+line.width,anchor+width),
    top:line.y,bottom:line.y+line.height};
  includeInk(box,context.measureText(entry.text),left,line.baseline,ratio);
  includeInk(box,metrics,anchor,line.baseline,ratio);
  if(!prepareDraftCanvas(canvas,context,page,line,box,scale,base))return null;
  context.font=font;
  context.save();
  context.translate(anchor,line.baseline);
  context.scale(ratio,1);
  context.fillText(value,0,0);
  context.restore();
  const clusters=order.map(glyph=>({...glyph,left:anchor+glyph.left*ratio,right:anchor+glyph.right*ratio}));
  return [{...row,end:value.length,clusters}];
}
