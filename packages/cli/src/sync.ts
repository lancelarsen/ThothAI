import { parseArgs } from 'node:util';
import { canonicalProjectRoot, readArtifact } from '../../filesystem/src/project-files.js';
import { applySync, reviewSync, inspectSyncCatalog } from '../../sync/src/index.js';

const help=`Thoth Sync

  thoth sync catalog --json
  thoth sync review --project <directory> --storage <directory> --request <relative-json> --codex-executable <absolute-path> --codex-home <directory> --json
  thoth sync apply --project <directory> --storage <directory> --request <relative-json> --codex-executable <absolute-path> --codex-home <directory> --expected-review <digest> --json

Use --request-stdin instead of --request for a bounded JSON request. Catalog
measures only this already running trusted helper. Review/apply require exact
installed pin, target pin and catalog digests in a version 1 sync-request.
No helper is downloaded or launched from project metadata. Existing setup
status/resume/rollback recover retained transactions without a host review.
`;
async function stdin():Promise<Buffer>{
  if(process.stdin.isTTY)throw new TypeError('Pipe a sync request through stdin.');
  const parts:Buffer[]=[];let size=0;const timer=setTimeout(()=>process.stdin.destroy(new Error('Sync input timed out.')),10000);
  try{for await(const part of process.stdin){const bytes=Buffer.isBuffer(part)?part:Buffer.from(part);size+=bytes.length;if(size>13*1024*1024)throw new TypeError('Sync input exceeds 13 MiB.');parts.push(bytes);}return Buffer.concat(parts);}
  finally{clearTimeout(timer);process.stdin.destroy();}
}
export async function syncCommand(args:string[]):Promise<number>{
  const {values,positionals}=parseArgs({args,strict:true,allowPositionals:true,options:{project:{type:'string'},storage:{type:'string'},request:{type:'string'},'request-stdin':{type:'boolean',default:false},'codex-executable':{type:'string'},'codex-home':{type:'string'},'expected-review':{type:'string'},json:{type:'boolean',default:false},help:{type:'boolean',short:'h'}}});
  if(values.help){process.stdout.write(help);return 0;}
  const action=positionals[0];if(positionals.length!==1||!['catalog','review','apply'].includes(action??''))throw new TypeError('Choose sync catalog, review, or apply.');
  let result:Record<string,unknown>;
  if(action==='catalog'){
    if(Object.entries(values).some(([key,value])=>!['json','help','request-stdin'].includes(key)&&value!==undefined)||values['request-stdin'])throw new TypeError('Catalog accepts only --json.');
    result=await inspectSyncCatalog();
  }else{
    if(!values.project||!values.storage||!values['codex-executable']||!values['codex-home']||Boolean(values.request)===values['request-stdin'])throw new TypeError('Sync requires project/storage, exactly one request source and explicit Codex executable/home.');
    if(action==='apply'?!values['expected-review']:values['expected-review']!==undefined)throw new TypeError('--expected-review is required only for apply.');
    const projectRoot=await canonicalProjectRoot(values.project),bytes=values['request-stdin']?await stdin():(await readArtifact(projectRoot,values.request!,{maxBytes:13*1024*1024}))?.bytes;
    if(!bytes)throw new TypeError('Sync request is missing.');
    let input:unknown;try{input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw new TypeError('Sync request is not valid UTF-8 JSON.');}
    const location={projectRoot,storageRoot:values.storage},host={executable:values['codex-executable'],codexHome:values['codex-home']};
    result=action==='review'?await reviewSync(location,input,host):await applySync(location,input,host,values['expected-review']!);
  }
  if(values.json)process.stdout.write(JSON.stringify(result,null,2)+'\n');
  else{process.stdout.write(`Sync ${action}: ${result.status??'inspected'}\n`);if(result.reviewDigest)process.stdout.write(`Review Digest: ${result.reviewDigest}\n`);if(result.transactionId)process.stdout.write(`Transaction: ${result.transactionId}\n`);for(const error of (result.errors??[]) as string[])process.stdout.write(error+'\n');process.stdout.write('Use --json for exact selection, preservation findings and limits.\n');}
  return action==='catalog'||['reviewed','applied','no-change'].includes(String(result.status))?0:1;
}
