// A CRLF is one terminator, even when the surrounding pattern backtracks.
const sourceLineEnd = /(?:\r\n|\r(?!\n)|\n)/u.source;
const explicitParCommand = /\\par(?:\{\})?/u.source;
const explicitParGap = `(?:[ \t]*${sourceLineEnd})+[ \t]*${explicitParCommand}[ \t]*(?:${sourceLineEnd}[ \t]*)+`;
const blankLineGap = `(?:[ \t]*${sourceLineEnd}){2,}[ \t]*`;
export const paragraphGap = new RegExp(
  "^(?:" + explicitParGap + "|" + blankLineGap + ")$",
  "u",
);

const punctuationLigatures=new Map([['---','—'],['--','–'],['``','“'],["''","”"]]);
const escapedProse=new Map([
  ['~','\u00a0'],['\\nobreakspace{}','\u00a0'],
  ['\\textbackslash{}','\\'],['\\textasciitilde{}','~'],['\\textasciicircum{}','^'],
  ['\\textless{}','<'],['\\textgreater{}','>'],['\\textquotesingle{}',"'"],['\\textasciigrave{}','`'],
  ['\\textendash{}','–'],['\\textemdash{}','—'],['\\textquotedblleft{}','“'],['\\textquotedblright{}','”'],
  ['{}-{}','-'],
]);

const explicitLineCommand = /\\{2}\*?(?:\[[^\]\\{}%\r\n]*\])?/u.source;
const explicitLineGap = `${explicitLineCommand}(?:[ \t]*${sourceLineEnd}[ \t]*)?`;
const plainDeleteBreak = new RegExp(
  "(" + explicitParGap + "|" + blankLineGap + "|" + explicitLineGap + ")",
  "u",
);

export function buildPlainProjection(entry){
  const shown=entry.text.split('\n');
  const raw=entry.content.split(plainDeleteBreak);
  if(raw.length!==shown.length*2-1)return null;
  const paragraphs=[];
  let start=0,editorStart=entry.start;
  for(const [i,text] of shown.entries()){
    const spelling=raw[i*2];
    if(!text)return null;
    const offsets=[0],editorOffsets=[editorStart];
    let display='',cursor=0,editorCursor=editorStart;
    for(const match of spelling.matchAll(
      /\\(?:(?:text[A-Za-z]+|nobreakspace)\{\}|[{}%&#_$ ])|\{\}-\{\}|~|---|--|``|''|[-`']|[ \t\r\n]+|[^ \t\r\n\\{}%&#_$~^`'\x00-\x1f\x7f-]+/gu
    )){
      if(match.index!==cursor)return null;
      const token=match[0];
      const rendered=entry.literalPunctuation?null:punctuationLigatures.get(token);
      if(rendered||token[0]==='\\'||token==='{}-{}'||token==='~'){
        const shown=rendered??escapedProse.get(token)??(token.length===2?token[1]:null);
        if(shown===null)return null;
        cursor+=token.length;
        editorCursor+=token.length;
        display+=shown;
        offsets.push(cursor);
        editorOffsets.push(editorCursor);
      }else if(/[ \t\r\n]/u.test(token[0])){
        cursor+=token.length;
        display+=' ';
        offsets.push(cursor);
        editorCursor+=token.replaceAll('\r\n','\n').length;
        editorOffsets.push(editorCursor);
      }else{
        display+=token;
        for(let j=0;j<token.length;j++){
          offsets.push(++cursor);
          editorOffsets.push(++editorCursor);
        }
      }
    }
    if(cursor!==spelling.length||display!==text)return null;
    paragraphs.push({text,offsets,editorOffsets,start});
    const gap=raw[i*2+1]??'';
    start+=spelling.length+gap.length;
    editorStart=editorCursor+gap.replaceAll('\r\n','\n').length;
  }
  return paragraphs;
}

// Resolve a single displayed paragraph for source navigation when another
// paragraph in the same entry contains a generated value.
export function literalParagraphSourceOffset(entry,offset){
  const shown=entry.text.split('\n'),raw=entry.content.split(plainDeleteBreak);
  if(raw.length!==shown.length*2-1||shown.some(text=>!text))return null;
  let displayStart=0,editorStart=entry.start;
  for(const [i,text] of shown.entries()){
    const content=raw[i*2],displayEnd=displayStart+text.length;
    if(offset>=displayStart&&offset<=displayEnd){
      if(entry.generatedAnchors.some(([from,to])=>from<displayEnd&&to>displayStart))return null;
      const projection=buildPlainProjection({text,content,start:editorStart,literalPunctuation:entry.literalPunctuation});
      return projection?.[0].editorOffsets[offset-displayStart]??null;
    }
    displayStart=displayEnd+1;
    editorStart+=(content+(raw[i*2+1]??'')).replaceAll('\r\n','\n').length;
  }
  return null;
}
