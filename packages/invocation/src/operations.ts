import {parseArgs} from 'node:util';
import {relative,isAbsolute,sep} from 'node:path';
import {id,localPath,parseRunArguments,requireInvocation,type Association} from './records.js';
import type {HostEnvironmentMode} from './environment.js';
export interface OperationSelection {family:string;destinations:readonly string[];projectRoot:string|null;storageRoot:string|null;hostMode:HostEnvironmentMode;hostExecutable:string|null}
const stringOptions=['project','storage','project-id','checkout-id','request','authority-map','pin','codex-executable','codex-home','expected-review','review-digest','transaction','operation','role','scope','query','decision','branch','version','source','source-root','archive-id','import-id','capture-id','view','cursor','limit','host'];
const booleanOptions=['json','request-stdin','help','initialize','history','capabilities'];
/** Destination classification is conservative: even read-only operations protect their selected roots. */
export function classifyOperation(input:readonly string[],association:Association|null):OperationSelection{
 const args=parseRunArguments(input);const parsed=parseArgs({args:[...args],allowPositionals:true,strict:true,options:Object.fromEntries([...stringOptions.map(name=>[name,{type:'string' as const}]),...booleanOptions.map(name=>[name,{type:'boolean' as const}])]),tokens:true});
 const positionals=parsed.positionals,values=parsed.values as Record<string,string|boolean|undefined>;
 const counts=new Set<string>();for(let i=0;i<args.length;i++){const value=args[i]!;if(value.startsWith('--')){const name=value.split('=')[0]!;requireInvocation(!counts.has(name),'duplicate-helper-option');counts.add(name);}}
 const family=positionals.join(' '),allowed=new Set(['helper','inspect','discover','propose','validate','preview','doctor','learn','recall','learning-lifecycle','learning-index rebuild','learning-index resume','learning-remove review','learning-remove apply','learning-remove resume','coordinate assess','setup init','setup review','setup apply','setup status','setup resume','setup rollback','sync catalog','sync review','sync apply','detach review','detach apply','core-proposal review','core-proposal apply','core-proposal resume','core-proposal read','history import','history list','history read','history capture run','history capture status','history capture recover']);
 requireInvocation(allowed.has(family),'unsupported-operation');
 const projectRoot=typeof values.project==='string'?values.project:null,storageRoot=typeof values.storage==='string'?values.storage:null;
 const noProject=family==='helper'||family==='sync catalog'||family==='history capture status'||family==='history capture recover'||family==='history list'||family==='history read';
 if(!values.help&&!noProject)requireInvocation(projectRoot,'project-selector-required');
 const needsStorage=/^(setup|doctor|learn$|learning-|sync (review|apply)|detach|core-proposal|history)/.test(family);
 if(!values.help&&needsStorage)requireInvocation(storageRoot,'storage-selector-required');
 for(const value of [projectRoot,storageRoot])if(value!==null)localPath(value);
 if(association&&!values.help&&family!=='sync catalog'){
  if(!noProject||projectRoot!==null)requireInvocation(projectRoot===association.projectRoot,'association-selector-mismatch');
  if(needsStorage||storageRoot!==null)requireInvocation(storageRoot===association.storageRoot,'association-selector-mismatch');
  if(values['project-id']!==undefined)requireInvocation(values['project-id']===association.projectId,'association-identity-mismatch');
  if(values['checkout-id']!==undefined)requireInvocation(values['checkout-id']===association.checkoutId,'association-identity-mismatch');
 }
 const destinations=[projectRoot,storageRoot].filter((value):value is string=>value!==null);
 const hostMode:HostEnvironmentMode=family==='setup review'||family==='setup apply'||family==='sync review'||family==='sync apply'||family==='history capture run'||family==='doctor'&&(values.host!==undefined||values['codex-executable']!==undefined||values['codex-home']!==undefined)?'codex-local':'none';
 if(family==='doctor'&&hostMode==='codex-local')requireInvocation(values.capabilities===true&&values.host==='codex','unsupported-host-channel');
 if(hostMode==='codex-local'&&!values.help){localPath(values['codex-home']);localPath(values['codex-executable']);destinations.push(values['codex-home']);}
 return Object.freeze({family,destinations:Object.freeze(destinations),projectRoot,storageRoot,hostMode,hostExecutable:hostMode==='codex-local'&&!values.help?values['codex-executable'] as string:null});
}
export function assertNonoverlap(destinations:readonly string[],protectedRoots:readonly string[]):void{
 const contains=(a:string,b:string)=>{const part=relative(process.platform==='win32'?a.toLowerCase():a,process.platform==='win32'?b.toLowerCase():b);return part===''||!isAbsolute(part)&&part!=='..'&&!part.startsWith(`..${sep}`);};
 for(const destination of destinations)for(const root of protectedRoots)requireInvocation(!contains(destination,root)&&!contains(root,destination),'protected-destination-overlap');
}
