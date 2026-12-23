// Name the build in the app header, so an installed copy can be identified
// without opening its files.
import {spawnSync} from 'node:child_process';

const git=(root,...args)=>spawnSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true});

export function buildLabel(version,root,run=git){
  const head=run(root,'rev-parse','--short=7','HEAD');
  const commit=head.status===0&&/^[0-9a-f]{7,40}$/u.test(head.stdout.trim())?head.stdout.trim():null;
  if(!commit)return {text:`v${version}`,title:`Texloom ${version}`};
  const changed=run(root,'diff','HEAD','--quiet').status!==0;
  return {text:`v${version} · ${commit}${changed?'+':''}`,
    title:`Texloom ${version}, built from commit ${commit}${changed?' with later changes':''}`};
}

export function showBuildLabel(html,{text,title}){
  const original='<small id="app-version" title="Texloom version">DESKTOP</small>';
  if(!html.includes(original))throw Error('The app header has no place for its version');
  return html.replace(original,()=>`<small id="app-version" title="${title}">${text}</small>`);
}
